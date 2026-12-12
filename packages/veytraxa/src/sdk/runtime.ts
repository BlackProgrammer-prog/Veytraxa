/// <reference types="@webgpu/types" preserve="true" />

import { compiledManifestUrl, readDataPlan } from "./resources.js";
import type { createDataExecution } from "../execution/data-webgpu.js";
import type {
  DataPlan,
  DataValues,
  DataView,
  Edge,
} from "../execution/data-model.js";

export type {
  DataPlan,
  DataView,
  DataValues,
  DataPoint,
  Edge,
} from "../execution/data-model.js";

export class EngineError extends Error {
  constructor(
    readonly code: "unsupported" | "device-lost" | "closed" | "load",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "EngineError";
  }
}

export interface EngineOptions {
  readonly canvas: HTMLCanvasElement;
  readonly fetch?: typeof fetch;
  readonly gpu?: GPU;
  readonly device?: GPUDevice;
  readonly signal?: AbortSignal;
  readonly onDeviceLost?: (error: EngineError) => void;
}

export interface SceneOptions {
  readonly initialChunks?: number;
  readonly maxGpuBytes?: number;
  readonly signal?: AbortSignal;
}

type Execution = Awaited<ReturnType<typeof createDataExecution>>;
export type SceneMetrics = ReturnType<Execution["stats"]>;

export interface SceneHandle {
  readonly plan: DataPlan;
  render(view?: DataView): void;
  pick(x: number, y: number, view?: DataView): number | undefined;
  point(index: number): ReturnType<Execution["point"]>;
  updatePoint(index: number, values: DataValues): void;
  updateEdge(index: number, edge: Edge): void;
  loadAll(): Promise<void>;
  stats(): SceneMetrics;
  dispose(): void;
}

export interface Engine {
  load(manifest: string | URL, options?: SceneOptions): Promise<SceneHandle>;
  dispose(): void;
}

export const defaultDataView: DataView = Object.freeze({
  panX: 0,
  panY: 0,
  zoom: 1,
  yaw: 0,
  pitch: 0,
  min: -1e7,
  max: 1e7,
  from: 0,
  to: 16777215,
});

export function getGraphicsCapabilities() {
  return {
    secureContext: globalThis.isSecureContext === true,
    webgpu: typeof globalThis.navigator?.gpu?.requestAdapter === "function",
  };
}

const canvasOwners = new WeakSet<HTMLCanvasElement>();

const deviceObservers = new WeakMap<
  GPUDevice,
  Set<(info: GPUDeviceLostInfo) => void>
>();

function observeDevice(
  device: GPUDevice,
  observer: (info: GPUDeviceLostInfo) => void,
) {
  let observers = deviceObservers.get(device);
  if (!observers) {
    const listeners = new Set<(info: GPUDeviceLostInfo) => void>();
    deviceObservers.set(device, listeners);
    void device.lost.then((info) => {
      deviceObservers.delete(device);
      for (const listener of listeners) queueMicrotask(() => listener(info));
      listeners.clear();
    });
    observers = listeners;
  }
  observers.add(observer);
  return () => observers.delete(observer);
}

/** One device per engine. Rendering stays under the host's scheduling control. */
export function createEngine(options: EngineOptions): Engine {
  const { canvas, device: borrowedDevice } = options;
  if (canvasOwners.has(canvas))
    throw new Error("Canvas already owned by a Veytraxa engine");
  options.signal?.throwIfAborted();
  canvasOwners.add(canvas);
  const lifetime = new AbortController();
  const request = options.fetch ?? globalThis.fetch;
  let initialization:
    Promise<{ device: GPUDevice; format: GPUTextureFormat }> | undefined;
  let context: GPUCanvasContext | undefined;
  let stopObserving: (() => void) | undefined;
  let current: SceneHandle | undefined;
  let job: AbortController | undefined;

  function dispose() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    options.signal?.removeEventListener("abort", dispose);
    stopObserving?.();
    stopObserving = undefined;
    current?.dispose();
    context?.unconfigure();
    context = undefined;
    canvasOwners.delete(canvas);
    if (!borrowedDevice)
      void initialization?.then(
        ({ device }) => device.destroy(),
        () => undefined,
      );
  }
  options.signal?.addEventListener("abort", dispose, { once: true });

  async function getDevice() {
    const gpu = options.gpu ?? globalThis.navigator?.gpu;
    if (!gpu) throw new EngineError("unsupported", "WebGPU is unavailable");
    const device = borrowedDevice ?? (await requestDevice(gpu));
    lifetime.signal.throwIfAborted();
    stopObserving = observeDevice(device, (info) => {
      if (lifetime.signal.aborted) return;
      dispose();
      options.onDeviceLost?.(
        new EngineError("device-lost", info.message || "WebGPU device lost"),
      );
    });
    return { device, format: gpu.getPreferredCanvasFormat() };
  }

  async function requestDevice(gpu: GPU) {
    const adapter = await gpu.requestAdapter();
    lifetime.signal.throwIfAborted();
    if (!adapter)
      throw new EngineError("unsupported", "No WebGPU adapter is available");
    const device = await adapter.requestDevice();
    if (lifetime.signal.aborted) {
      device.destroy();
      lifetime.signal.throwIfAborted();
    }
    return device;
  }

  return {
    async load(input, sceneOptions = {}) {
      if (lifetime.signal.aborted)
        throw new EngineError("closed", "Engine is disposed");
      sceneOptions.signal?.throwIfAborted();
      const url = compiledManifestUrl(input, canvas.ownerDocument.baseURI);
      job?.abort();
      const operation = new AbortController();
      job = operation;
      const signal = AbortSignal.any([
        operation.signal,
        lifetime.signal,
        ...(sceneOptions.signal ? [sceneOptions.signal] : []),
      ]);
      const manifestSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(20000),
      ]);
      let execution: Execution | undefined;
      let committed = false;
      try {
        initialization ??= getDevice().catch((error: unknown) => {
          initialization = undefined;
          throw error;
        });
        const [{ device, format }, plan, module] = await Promise.all([
          initialization,
          readDataPlan(url, request, manifestSignal),
          import("../execution/data-webgpu.js"),
        ]);
        signal.throwIfAborted();
        execution = await module.createDataExecution(device, plan, {
          manifestUrl: url,
          format,
          fetch: request,
          signal,
          watchDeviceLoss: false,
          ...(sceneOptions.initialChunks === undefined
            ? {}
            : { initialChunks: sceneOptions.initialChunks }),
          ...(sceneOptions.maxGpuBytes === undefined
            ? {}
            : { maxGpuBytes: sceneOptions.maxGpuBytes }),
        });
        signal.throwIfAborted();
        const target = context ?? canvas.getContext("webgpu");
        if (!target)
          throw new EngineError(
            "unsupported",
            "WebGPU canvas context is unavailable",
          );
        canvas.width = plan.width;
        canvas.height = plan.height;
        target.configure({ device, format, alphaMode: "opaque" });
        context = target;
        current?.dispose();
        const scene = execution;
        const handle: SceneHandle = {
          plan,
          render(view = defaultDataView) {
            signal.throwIfAborted();
            scene.draw(target.getCurrentTexture().createView(), view);
          },
          pick(x, y, view = defaultDataView) {
            signal.throwIfAborted();
            return scene.pick(x, y, view);
          },
          point(index) {
            signal.throwIfAborted();
            return scene.point(index);
          },
          updatePoint: scene.updatePoint,
          updateEdge: scene.updateEdge,
          loadAll: scene.loadAll,
          stats: scene.stats,
          dispose() {
            sceneOptions.signal?.removeEventListener("abort", handle.dispose);
            operation.abort();
            scene.destroy();
            if (current === handle) current = undefined;
          },
        };
        sceneOptions.signal?.addEventListener("abort", handle.dispose, {
          once: true,
        });
        current = handle;
        committed = true;
        return handle;
      } catch (error) {
        execution?.destroy();
        if (signal.aborted) signal.throwIfAborted();
        if (error instanceof EngineError) throw error;
        throw new EngineError("load", "Could not load Veytraxa data scene", {
          cause: error,
        });
      } finally {
        if (job === operation) job = undefined;
        if (!committed) operation.abort();
      }
    },
    dispose,
  };
}
