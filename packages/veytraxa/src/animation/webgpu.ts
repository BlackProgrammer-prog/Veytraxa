/// <reference types="@webgpu/types" preserve="true" />

import { fetchAnimationAsset } from "./asset.js";
import type { AnimationAssetCache } from "./asset-cache.js";
import type { AnimationPlan } from "./model.js";
import { boundedTick, createAnimationPlayer } from "./runtime.js";

const shaderCap = 64 * 1024;
const sceneCap = 16 * 1024 * 1024;

export interface GpuAnimationOptions {
  readonly format: GPUTextureFormat;
  readonly manifestUrl: URL;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly cache?: AnimationAssetCache;
}

export async function createGpuAnimationPlayer(
  device: GPUDevice,
  plan: AnimationPlan,
  options: GpuAnimationOptions,
) {
  const descriptor = plan.gpu;
  if (
    !descriptor ||
    descriptor.layout !== 1 ||
    !Number.isSafeInteger(descriptor.layerBase) ||
    descriptor.layerBase < 4 * plan.tracks.length ||
    descriptor.data.bytes !==
      4 * (descriptor.layerBase + 8 * plan.layers.length)
  )
    throw new Error("Missing or incompatible animation GPU layout");
  const cap = Math.min(
    sceneCap,
    device.limits.maxStorageBufferBindingSize ?? 0,
    device.limits.maxBufferSize ?? 0,
  );
  const request = options.fetch ?? globalThis.fetch;
  const [data, wgsl] = await Promise.all([
    fetchAnimationAsset(
      descriptor.data,
      options.manifestUrl,
      `gpu-${descriptor.data.sha256}.bin`,
      cap,
      request,
      options.signal,
      options.cache,
    ),
    fetchAnimationAsset(
      descriptor.shader,
      options.manifestUrl,
      `animation-${descriptor.shader.sha256}.wgsl`,
      shaderCap,
      request,
      options.signal,
      options.cache,
    ),
  ]);
  const module = device.createShaderModule({
    code: new TextDecoder("utf-8", { fatal: true }).decode(wgsl),
  });
  const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  const [compute, terrain] = await Promise.all([
    device.createComputePipelineAsync({
      layout: "auto",
      compute: { module, entryPoint: "evaluate" },
    }),
    device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: {
        module,
        entryPoint: "fragment",
        targets: [
          { format: options.format, blend: { color: blend, alpha: blend } },
        ],
      },
      primitive: { topology: "triangle-list" },
    }),
  ]);
  options.signal?.throwIfAborted();

  const resources: GPUBuffer[] = [];
  function allocate(size: number, usage: GPUBufferUsageFlags) {
    const buffer = device.createBuffer({ size, usage });
    resources.push(buffer);
    return buffer;
  }
  function release() {
    for (const resource of resources) resource.destroy();
  }
  try {
    const count = plan.tracks.length;
    const values = new Int32Array(Math.max(1, count));
    const storage = allocate(
      data.byteLength,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    );
    const channels = allocate(
      values.byteLength,
      GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    );
    const controls = allocate(
      32,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );
    const settings = new ArrayBuffer(32);
    const integer = new Uint32Array(settings);
    const float = new Float32Array(settings);
    float[0] = plan.width;
    float[1] = plan.height;
    integer[5] = count;
    integer[6] = descriptor.layerBase;
    device.queue.writeBuffer(storage, 0, data);
    const common = [
      { binding: 0, resource: { buffer: storage } },
      { binding: 3, resource: { buffer: controls } },
    ];
    const computeBindings = device.createBindGroup({
      layout: compute.getBindGroupLayout(0),
      entries: [...common, { binding: 1, resource: { buffer: channels } }],
    });
    const drawBindings = device.createBindGroup({
      layout: terrain.getBindGroupLayout(0),
      entries: [...common, { binding: 2, resource: { buffer: channels } }],
    });
    let usable = true;
    let trackTick = -1;
    let originX = 0;
    let originY = 0;
    let sampleUploads = 0;
    let controlUploads = 0;
    let dispatches = 0;
    let submittedFrames = 0;
    // The logical state stays on the Canvas-compatible model for hit testing and fallback.
    const semantic = createAnimationPlayer(plan, request);
    const stop = () => {
      if (usable) {
        usable = false;
        release();
      }
    };
    void device.lost.then(stop);
    return {
      get available() {
        return usable;
      },
      stats() {
        return {
          sampleUploads,
          controlUploads,
          dispatches,
          submittedFrames,
          staticBytes: data.byteLength,
          gpuBufferBytes:
            data.byteLength + values.byteLength + settings.byteLength,
        };
      },
      dispose: stop,
      setOffset(x: number, y: number) {
        semantic.setOffset(x, y);
        originX = x;
        originY = y;
      },
      hit(tick: number, x: number, y: number) {
        semantic.sample(tick);
        return semantic.hit(x, y);
      },
      draw(
        view: GPUTextureView,
        tick: number,
        mode: "gpu" | "cpu" = "gpu",
      ): boolean {
        if (!usable) return false;
        const frame = boundedTick(tick, plan.durationTicks);
        integer[4] = frame;
        float[2] = originX;
        float[3] = originY;
        device.queue.writeBuffer(controls, 0, settings);
        controlUploads += settings.byteLength;
        const encoder = device.createCommandEncoder();
        if (count && frame !== trackTick) {
          if (mode === "cpu") {
            semantic.sample(frame);
            for (let i = 0; i < count; i++) values[i] = semantic.trackValue(i);
            device.queue.writeBuffer(channels, 0, values);
            sampleUploads += values.byteLength;
          } else {
            const pass = encoder.beginComputePass();
            pass.setPipeline(compute);
            pass.setBindGroup(0, computeBindings);
            pass.dispatchWorkgroups(Math.ceil(count / 64));
            pass.end();
            dispatches++;
          }
          trackTick = frame;
        }
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view,
              loadOp: "clear",
              clearValue: { r: 0, g: 0, b: 0, a: 0 },
              storeOp: "store",
            },
          ],
        });
        pass.setPipeline(terrain);
        pass.setBindGroup(0, drawBindings);
        pass.draw(6, plan.layers.length);
        pass.end();
        device.queue.submit([encoder.finish()]);
        submittedFrames++;
        return true;
      },
      copyTrackValues(encoder: GPUCommandEncoder, target: GPUBuffer) {
        if (!usable || trackTick < 0 || target.size < count * 4)
          throw new Error("No GPU track result");
        if (count)
          encoder.copyBufferToBuffer(channels, 0, target, 0, count * 4);
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
