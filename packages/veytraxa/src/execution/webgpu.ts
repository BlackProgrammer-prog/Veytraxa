/// <reference types="@webgpu/types" preserve="true" />

import { boundedTick } from "../animation/runtime.js";
import { fetchExecutionAsset } from "./assets.js";
import {
  assertExecutionPlan,
  baseX,
  baseY,
  chunkBytes,
  configBytes,
  groupSize,
  sampleParticle,
} from "./model.js";
import type { ParticleExecutionPlan } from "./model.js";

export type ParticleMode = "gpu" | "cpu-upload";
export interface ParticleGpuOptions {
  readonly format: GPUTextureFormat;
  readonly manifestUrl: URL;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxGpuBytes?: number;
  readonly reuseRenderCommands?: boolean;
}
export interface ParticleFrame {
  readonly tick: number;
  readonly changed: number;
  readonly mode?: ParticleMode;
  readonly selected?: string;
  readonly clear?: GPUColor;
  readonly computeTimestamps?: GPUComputePassTimestampWrites;
  readonly renderTimestamps?: GPURenderPassTimestampWrites;
  readonly observeCpu?: (
    phase: "validation" | "upload" | "encode" | "submit",
    ms: number,
  ) => void;
}

export async function createParticleExecution(
  device: GPUDevice,
  plan: ParticleExecutionPlan,
  options: ParticleGpuOptions,
) {
  assertExecutionPlan(plan);
  const { scene, data, resources } = plan;
  const count = data.count;
  const staticBytes = data.layout === "procedural" ? 4 : data.positionBytes;
  const totalBytes = configBytes + data.positionBytes + staticBytes;
  const budget = options.maxGpuBytes ?? 32 * 1024 * 1024;
  const timeout = options.timeoutMs ?? 15_000;
  if (
    !Number.isSafeInteger(budget) ||
    budget < totalBytes ||
    Math.max(data.positionBytes, staticBytes) >
      Math.min(
        device.limits.maxStorageBufferBindingSize,
        device.limits.maxBufferSize,
      ) ||
    Math.ceil(count / groupSize) >
      device.limits.maxComputeWorkgroupsPerDimension ||
    device.limits.maxComputeInvocationsPerWorkgroup < groupSize ||
    device.limits.maxComputeWorkgroupSizeX < groupSize
  )
    throw new Error(
      "Particle execution exceeds the GPU budget or device limits",
    );
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60_000)
    throw new RangeError("Invalid execution preparation timeout");
  const deadline = AbortSignal.timeout(timeout);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  const request = options.fetch ?? globalThis.fetch;
  const fetchAsset = (
    descriptor: typeof resources.parameters,
    role: "parameters" | "positions" | "particles",
    cap: number,
  ) =>
    fetchExecutionAsset(
      descriptor,
      role,
      options.manifestUrl,
      cap,
      request,
      signal,
    );
  const buffers: GPUBuffer[] = [];
  let usable = true;
  const cleanup = () => {
    usable = false;
    for (const buffer of buffers.splice(0)) buffer.destroy();
  };
  void device.lost.then(cleanup);
  const checkActive = () => {
    signal.throwIfAborted();
    if (!usable) throw new Error("GPU device lost during preparation");
  };
  function allocate(size: number, usage: GPUBufferUsageFlags) {
    const buffer = device.createBuffer({ size, usage });
    buffers.push(buffer);
    return buffer;
  }
  try {
    const [config, shader] = await Promise.all([
      fetchAsset(resources.parameters, "parameters", configBytes),
      fetchAsset(resources.shader, "particles", 64 * 1024),
    ]);
    checkActive();
    const settings = new DataView(
      config.buffer,
      config.byteOffset,
      config.byteLength,
    );
    const expected = [
      1,
      scene.width,
      scene.height,
      count,
      scene.ticksPerSecond,
      scene.durationTicks,
      groupSize,
      8,
    ];
    if (expected.some((value, i) => settings.getUint32(i * 4, true) !== value))
      throw new Error("Execution parameters do not match the manifest");

    const module = device.createShaderModule({
      code: new TextDecoder("utf-8", { fatal: true }).decode(shader),
    });
    const [compute, raster] = await Promise.all([
      device.createComputePipelineAsync({
        layout: "auto",
        compute: { module, entryPoint: plan.compute.entry },
      }),
      device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: plan.render.vertex },
        fragment: {
          module,
          entryPoint: plan.render.fragment,
          targets: [{ format: options.format }],
        },
        primitive: { topology: "triangle-list" },
      }),
    ]);
    checkActive();
    const control = allocate(
      configBytes,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );
    const positions = allocate(
      data.positionBytes,
      GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    );
    const initial = allocate(
      staticBytes,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    );
    let initialUploadBytes = 0;
    for (const chunk of resources.chunks) {
      const bytes = await fetchAsset(chunk, "positions", chunkBytes);
      checkActive();
      device.queue.writeBuffer(initial, chunk.offset, bytes);
      initialUploadBytes += bytes.byteLength;
    }
    const uniform = { binding: 0, resource: { buffer: control } };
    const computeBind = device.createBindGroup({
      layout: compute.getBindGroupLayout(0),
      entries: [
        uniform,
        { binding: 1, resource: { buffer: positions } },
        { binding: 2, resource: { buffer: initial } },
      ],
    });
    const rasterBind = device.createBindGroup({
      layout: raster.getBindGroupLayout(0),
      entries: [uniform, { binding: 3, resource: { buffer: positions } }],
    });
    const renderCommands = options.reuseRenderCommands
      ? (() => {
          const encoder = device.createRenderBundleEncoder({
            colorFormats: [options.format],
          });
          encoder.setPipeline(raster);
          encoder.setBindGroup(0, rasterBind);
          encoder.draw(plan.render.verticesPerInstance, count);
          return [encoder.finish()];
        })()
      : undefined;
    const params = new Uint32Array(8);
    params.set([scene.width, scene.height, count]);
    let cpu: Uint32Array<ArrayBuffer> | undefined;
    let controlUploadBytes = 0,
      cpuUploadBytes = 0,
      computeInvocations = 0;
    let priorChanged: number | undefined,
      priorTick: number | undefined,
      priorMode: ParticleMode | undefined;
    const fallbackClear = { r: 0.09, g: 0.13, b: 0.19, a: 1 };
    return {
      draw(
        view: GPUTextureView,
        frame: ParticleFrame,
        after?: (encoder: GPUCommandEncoder) => void,
      ) {
        if (!usable) return false;
        const measure = frame.observeCpu;
        const validationStart = measure ? performance.now() : 0;
        const { changed, mode = "gpu", selected } = frame;
        if (
          !Number.isSafeInteger(changed) ||
          changed < 0 ||
          changed > count ||
          (mode !== "gpu" && mode !== "cpu-upload")
        )
          throw new RangeError("Invalid particle frame");
        const tick = boundedTick(frame.tick, scene.durationTicks);
        const previous = priorMode === mode ? priorChanged : undefined;
        const recompute =
          previous === undefined || changed !== previous || tick !== priorTick;
        const limit =
          previous === undefined
            ? count
            : recompute
              ? Math.max(previous, changed)
              : 0;
        const selectedIndex =
          selected === undefined
            ? 0xffff_ffff
            : sampleParticle(plan, selected, tick, changed)?.index;
        if (selectedIndex === undefined)
          throw new RangeError("Unknown particle identity");
        params[3] = changed;
        params[4] = tick;
        params[5] = limit;
        params[6] = selectedIndex;
        if (measure) measure("validation", performance.now() - validationStart);
        const uploadStart = measure ? performance.now() : 0;
        device.queue.writeBuffer(control, 0, params);
        controlUploadBytes += params.byteLength;

        if (mode === "cpu-upload" && recompute) {
          cpu ??= new Uint32Array(2 * count);
          for (let i = 0; i < count; i++) {
            cpu[2 * i] = baseX(i, scene.width) + (i < changed ? tick % 5 : 0);
            cpu[2 * i + 1] = baseY(i, scene.height);
          }
          device.queue.writeBuffer(positions, 0, cpu);
          cpuUploadBytes += cpu.byteLength;
        }
        if (measure) measure("upload", performance.now() - uploadStart);
        const encodeStart = measure ? performance.now() : 0;
        const encoder = device.createCommandEncoder();
        if (mode === "gpu" && limit > 0) {
          const pass = encoder.beginComputePass(
            frame.computeTimestamps
              ? { timestampWrites: frame.computeTimestamps }
              : {},
          );
          pass.setPipeline(compute);
          pass.setBindGroup(0, computeBind);
          pass.dispatchWorkgroups(Math.ceil(limit / groupSize));
          pass.end();
          computeInvocations += limit;
        }
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view,
              clearValue: frame.clear ?? fallbackClear,
              loadOp: "clear",
              storeOp: "store",
            },
          ],
          ...(frame.renderTimestamps
            ? { timestampWrites: frame.renderTimestamps }
            : {}),
        });
        if (renderCommands) pass.executeBundles(renderCommands);
        else {
          pass.setPipeline(raster);
          pass.setBindGroup(0, rasterBind);
          pass.draw(plan.render.verticesPerInstance, count);
        }
        pass.end();
        after?.(encoder);
        const command = encoder.finish();
        if (measure) measure("encode", performance.now() - encodeStart);
        const submitStart = measure ? performance.now() : 0;
        device.queue.submit([command]);
        if (measure) measure("submit", performance.now() - submitStart);
        priorChanged = changed;
        priorTick = tick;
        priorMode = mode;
        return true;
      },
      copyPositions(encoder: GPUCommandEncoder, destination: GPUBuffer) {
        if (!usable || destination.size < positions.size)
          throw new Error(
            "Particle positions are unavailable for the requested copy",
          );
        encoder.copyBufferToBuffer(
          positions,
          0,
          destination,
          0,
          positions.size,
        );
      },
      inspect(id: string, tick: number, changed: number) {
        return sampleParticle(plan, id, tick, changed);
      },
      stats() {
        return {
          totalBytes,
          initialUploadBytes,
          controlUploadBytes,
          cpuUploadBytes,
          computeInvocations,
          usable,
        };
      },
      destroy: cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
