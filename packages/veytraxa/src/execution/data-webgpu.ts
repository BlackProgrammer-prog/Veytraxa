/// <reference types="@webgpu/types" preserve="true" />

import { fetchExecutionAsset } from "./assets.js";
import {
  assertDataPlan,
  dataViewBytes,
  pointStride,
  pointsPerChunk,
  prepareDataView,
} from "./data-model.js";
import type {
  Bounds,
  DataPlan,
  DataPoint,
  DataView,
  DataValues,
  Edge,
} from "./data-model.js";

export interface DataGpuOptions {
  readonly manifestUrl: URL;
  readonly format: GPUTextureFormat;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly maxGpuBytes?: number;
  readonly initialChunks?: number;
  readonly partitionCulling?: boolean;
  readonly watchDeviceLoss?: boolean;
}

const marginRange = (
  values: Float32Array,
  row: number,
  bounds: Bounds,
  direction: 0 | 1,
) => {
  let total = values[row + 3] ?? 0;
  for (let i = 0; i < 3; i++) {
    const scale = values[row + i] ?? 0;
    total +=
      scale * (bounds[i * 2 + (scale < 0 ? 1 - direction : direction)] ?? 0);
  }
  return total;
};

export async function createDataExecution(
  device: GPUDevice,
  plan: DataPlan,
  options: DataGpuOptions,
) {
  assertDataPlan(plan);
  const bytes = plan.pointCount * pointStride;
  const edgeBytes = plan.edgeCount * 8;
  const allocatedBytes = bytes + edgeBytes + dataViewBytes;
  const budget = options.maxGpuBytes ?? 32 * 1024 * 1024;
  if (
    !Number.isSafeInteger(budget) ||
    allocatedBytes > budget ||
    Math.max(bytes, edgeBytes) >
      Math.min(
        device.limits.maxStorageBufferBindingSize,
        device.limits.maxBufferSize,
      )
  )
    throw new Error("Data execution exceeds memory budget or device limits");
  const prefix = options.initialChunks ?? plan.chunks.length;
  if (
    !Number.isSafeInteger(prefix) ||
    prefix < 1 ||
    prefix > plan.chunks.length
  )
    throw new RangeError("Invalid initial data chunk count");
  const lifetime = new AbortController();
  const request = options.fetch ?? globalThis.fetch;
  const signal = () =>
    AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(20000),
      ...(options.signal ? [options.signal] : []),
    ]);
  const resources: GPUBuffer[] = [];
  const release = () => {
    lifetime.abort();
    for (const buffer of resources.splice(0)) buffer.destroy();
  };
  if (options.watchDeviceLoss !== false) void device.lost.then(release);
  const ensure = () => {
    lifetime.signal.throwIfAborted();
    options.signal?.throwIfAborted();
  };
  const make = (size: number, usage: GPUBufferUsageFlags) => {
    const buffer = device.createBuffer({ size, usage });
    resources.push(buffer);
    return buffer;
  };
  const acquire = async (
    asset: DataPlan["shader"],
    role: "data-points" | "data-edges" | "data-labels" | "data-shader",
    cap: number,
  ) => {
    const data = await fetchExecutionAsset(
      asset,
      role,
      options.manifestUrl,
      cap,
      request,
      signal(),
    );
    ensure();
    return data;
  };
  try {
    const [shaderData, labelData] = await Promise.all([
      acquire(plan.shader, "data-shader", 64 * 1024),
      acquire(plan.ids, "data-labels", 32 * 1024 * 1024),
    ]);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const labelDataDecoded: unknown = JSON.parse(decoder.decode(labelData));
    if (
      !Array.isArray(labelDataDecoded) ||
      labelDataDecoded.length !== plan.pointCount ||
      !labelDataDecoded.every(
        (id: unknown) =>
          typeof id === "string" && id.length > 0 && id.length <= 96,
      ) ||
      new Set(labelDataDecoded).size !== plan.pointCount
    )
      throw new Error("Invalid data scene identity table");
    const labels = labelDataDecoded as string[];
    const module = device.createShaderModule({
      code: decoder.decode(shaderData),
    });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter(
      (message) => message.type === "error",
    );
    if (errors.length)
      throw new Error(
        errors
          .map(
            (message) =>
              `WGSL ${message.lineNum}:${message.linePos} ${message.message}`,
          )
          .join("\n"),
      );
    const descriptor = (
      entryPoint: string,
      topology: GPUPrimitiveTopology,
    ): GPURenderPipelineDescriptor => ({
      layout: "auto",
      vertex: { module, entryPoint },
      fragment: {
        module,
        entryPoint: "paint",
        targets: [{ format: options.format }],
      },
      primitive: { topology },
    });
    const [pointsPipeline, edgesPipeline] = await Promise.all([
      device.createRenderPipelineAsync(
        descriptor("pointVertex", "triangle-list"),
      ),
      plan.edges
        ? device.createRenderPipelineAsync(
            descriptor("edgeVertex", "line-list"),
          )
        : undefined,
    ]);
    ensure();
    const control = make(
      dataViewBytes,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );
    const pointBuffer = make(
      bytes,
      GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    );
    const edgeBuffer = plan.edges
      ? make(
          edgeBytes,
          GPUBufferUsage.STORAGE |
            GPUBufferUsage.COPY_DST |
            GPUBufferUsage.COPY_SRC,
        )
      : undefined;
    const common = [
      { binding: 0, resource: { buffer: control } },
      { binding: 1, resource: { buffer: pointBuffer } },
    ];
    const pointBindings = device.createBindGroup({
      layout: pointsPipeline.getBindGroupLayout(0),
      entries: common,
    });
    const edgeBindings =
      edgesPipeline && edgeBuffer
        ? device.createBindGroup({
            layout: edgesPipeline.getBindGroupLayout(0),
            entries: [
              ...common,
              { binding: 2, resource: { buffer: edgeBuffer } },
            ],
          })
        : undefined;
    const coordinates = new Float32Array(bytes / 4);
    const uniforms = new Float32Array(dataViewBytes / 4);
    const dirtyChunks = new Set<number>();
    let chunksLoaded = 0,
      pointsLoaded = 0,
      edgesLoaded = false,
      uploads = 0,
      uniformBytes = 0,
      drawCalls = 0;
    let pending = Promise.resolve();
    function loadThrough(end: number) {
      const job = pending.then(async () => {
        ensure();
        while (chunksLoaded < end) {
          const chunk = plan.chunks[chunksLoaded];
          if (!chunk) throw new RangeError("Data chunk is out of bounds");
          const part = await acquire(
            chunk,
            "data-points",
            pointsPerChunk * pointStride,
          );
          const data = new Float32Array(
            part.buffer,
            part.byteOffset,
            part.byteLength / 4,
          );
          for (let index = 0; index < data.length; index += 8) {
            for (let axis = 0; axis < 5; axis++) {
              const value = data[index + axis];
              const low =
                axis < 3 ? chunk.bounds[axis * 2] : axis === 3 ? -1e7 : 0;
              const high =
                axis < 3
                  ? chunk.bounds[axis * 2 + 1]
                  : axis === 3
                    ? 1e7
                    : 16777215;
              if (
                value === undefined ||
                !Number.isFinite(value) ||
                low === undefined ||
                high === undefined ||
                value < low ||
                value > high ||
                (axis === 4 && !Number.isSafeInteger(value))
              )
                throw new Error("Packed data point exceeds declared bounds");
            }
          }
          coordinates.set(data, chunk.start * 8);
          device.queue.writeBuffer(
            pointBuffer,
            chunk.start * pointStride,
            part,
          );
          uploads += part.byteLength;
          pointsLoaded += chunk.count;
          chunksLoaded++;
        }
        if (
          chunksLoaded === plan.chunks.length &&
          plan.edges &&
          edgeBuffer &&
          !edgesLoaded
        ) {
          const part = await acquire(plan.edges, "data-edges", edgeBytes);
          const values = new Uint32Array(
            part.buffer,
            part.byteOffset,
            part.byteLength / 4,
          );
          for (let i = 0; i < values.length; i += 2) {
            const a = values[i],
              b = values[i + 1];
            if (
              a === undefined ||
              b === undefined ||
              a >= pointsLoaded ||
              b >= pointsLoaded ||
              a === b
            )
              throw new Error("Packed graph edge references invalid endpoints");
          }
          device.queue.writeBuffer(edgeBuffer, 0, part);
          uploads += part.byteLength;
          edgesLoaded = true;
        }
      });
      pending = job.catch(() => undefined);
      return job;
    }
    await loadThrough(prefix);
    return {
      async loadAll() {
        await loadThrough(plan.chunks.length);
      },
      draw(
        target: GPUTextureView,
        view: DataView,
        after?: (encoder: GPUCommandEncoder) => void,
        timestampWrites?: GPURenderPassTimestampWrites,
      ) {
        ensure();
        prepareDataView(view, plan, uniforms);
        device.queue.writeBuffer(control, 0, uniforms);
        uniformBytes += uniforms.byteLength;
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: target,
              loadOp: "clear",
              storeOp: "store",
              clearValue: { r: 0.06, g: 0.09, b: 0.14, a: 1 },
            },
          ],
          ...(timestampWrites ? { timestampWrites } : {}),
        });
        if (edgesLoaded && edgesPipeline && edgeBindings) {
          pass.setPipeline(edgesPipeline);
          pass.setBindGroup(0, edgeBindings);
          pass.draw(2, plan.edgeCount);
          drawCalls++;
        }
        pass.setPipeline(pointsPipeline);
        pass.setBindGroup(0, pointBindings);
        if (options.partitionCulling) {
          for (let i = 0; i < chunksLoaded; i++) {
            const chunk = plan.chunks[i];
            if (!chunk) continue;
            const { bounds } = chunk;
            if (
              !dirtyChunks.has(i) &&
              (marginRange(uniforms, 0, bounds, 0) > 1 + 12 / plan.width ||
                marginRange(uniforms, 0, bounds, 1) < -1 - 12 / plan.width ||
                marginRange(uniforms, 4, bounds, 0) > 1 + 12 / plan.height ||
                marginRange(uniforms, 4, bounds, 1) < -1 - 12 / plan.height)
            )
              continue;
            pass.draw(6, chunk.count, 0, chunk.start);
            drawCalls++;
          }
        } else {
          pass.draw(6, pointsLoaded);
          drawCalls++;
        }
        pass.end();
        after?.(encoder);
        device.queue.submit([encoder.finish()]);
      },
      copyPoints(encoder: GPUCommandEncoder, target: GPUBuffer) {
        ensure();
        if (target.size < pointsLoaded * pointStride)
          throw new Error("Point readback buffer too small");
        encoder.copyBufferToBuffer(
          pointBuffer,
          0,
          target,
          0,
          pointsLoaded * pointStride,
        );
      },
      copyEdges(encoder: GPUCommandEncoder, target: GPUBuffer) {
        ensure();
        if (!edgeBuffer || !edgesLoaded || target.size < edgeBytes)
          throw new Error("Edge readback unavailable");
        encoder.copyBufferToBuffer(edgeBuffer, 0, target, 0, edgeBytes);
      },
      point(index: number): DataPoint | undefined {
        if (!Number.isSafeInteger(index) || index < 0 || index >= pointsLoaded)
          return undefined;
        const offset = index * 8;
        return [
          coordinates[offset] ?? 0,
          coordinates[offset + 1] ?? 0,
          coordinates[offset + 2] ?? 0,
          coordinates[offset + 3] ?? 0,
          coordinates[offset + 4] ?? 0,
          labels[index] ?? "",
        ];
      },
      pick(x: number, y: number, view: DataView) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
        const matrix = prepareDataView(
          view,
          plan,
          new Float32Array(dataViewBytes / 4),
        );
        const [
          xa = 0,
          xb = 0,
          xc = 0,
          xd = 0,
          ya = 0,
          yb = 0,
          yc = 0,
          yd = 0,
          min = 0,
          max = 0,
          from = 0,
          to = 0,
        ] = matrix;
        let best = 36,
          result: number | undefined;
        for (let i = 0; i < pointsLoaded; i++) {
          const offset = i * 8;
          const px = coordinates[offset] ?? 0,
            py = coordinates[offset + 1] ?? 0,
            pz = coordinates[offset + 2] ?? 0;
          const metric = coordinates[offset + 3] ?? 0,
            time = coordinates[offset + 4] ?? 0;
          if (metric < min || metric > max || time < from || time > to)
            continue;
          const screenX =
            ((1 + xa * px + xb * py + xc * pz + xd) * plan.width) / 2;
          const screenY =
            ((1 - ya * px - yb * py - yc * pz - yd) * plan.height) / 2;
          const distance = (x - screenX) ** 2 + (y - screenY) ** 2;
          if (distance <= best) {
            best = distance;
            result = i;
          }
        }
        return result;
      },
      updatePoint(index: number, point: DataValues) {
        ensure();
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= pointsLoaded ||
          point.length !== 5
        )
          throw new RangeError("Unloaded data point");
        const values = point;
        if (
          values.some(
            (value, j) =>
              !Number.isFinite(value) ||
              (j < 3
                ? Math.abs(value) > 2
                : j === 3
                  ? Math.abs(value) > 1e7
                  : !Number.isSafeInteger(value) ||
                    value < 0 ||
                    value > 16777215),
          )
        )
          throw new RangeError("Invalid point update");
        const offset = index * (pointStride / Float32Array.BYTES_PER_ELEMENT);
        coordinates.set(values, offset);
        coordinates.fill(
          0,
          offset + 5,
          offset + pointStride / Float32Array.BYTES_PER_ELEMENT,
        );
        device.queue.writeBuffer(
          pointBuffer,
          index * pointStride,
          coordinates,
          offset,
          pointStride / Float32Array.BYTES_PER_ELEMENT,
        );
        dirtyChunks.add(Math.floor(index / pointsPerChunk));
        uploads += pointStride;
      },
      updateEdge(index: number, [a, b]: Edge) {
        ensure();
        if (
          !edgeBuffer ||
          !edgesLoaded ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= plan.edgeCount ||
          !Number.isSafeInteger(a) ||
          !Number.isSafeInteger(b) ||
          Math.min(a, b) < 0 ||
          Math.max(a, b) >= pointsLoaded ||
          a === b
        )
          throw new RangeError("Invalid edge update");
        device.queue.writeBuffer(
          edgeBuffer,
          index * 8,
          new Uint32Array([a, b]),
        );
        uploads += 8;
      },
      stats() {
        return {
          allocatedBytes,
          cpuCoordinateBytes: coordinates.byteLength,
          chunksLoaded,
          pointsLoaded,
          edgesLoaded: edgesLoaded ? plan.edgeCount : 0,
          uploads,
          uniformBytes,
          drawCalls,
        };
      },
      destroy: release,
    };
  } catch (error) {
    release();
    throw error;
  }
}
