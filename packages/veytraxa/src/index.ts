/** Browser-safe ports. Runtime implementations will live behind these boundaries. */
export interface Clock {
  now(): number;
}

export type FetchPort = (
  request: Request,
  signal: AbortSignal,
) => Promise<Response>;

export interface SceneEvent {
  readonly atMs: number;
  readonly sceneId: string;
  readonly kind: string;
}

export type TelemetryPort = (event: SceneEvent) => void;

export interface CachePort {
  hasVerified(contentId: string): boolean;
}

export interface GpuPort<Adapter> {
  requestAdapter(): Promise<Adapter | null>;
}

export interface PolicyStatePort<State> {
  snapshot(): Readonly<State>;
}

export function validatePriority(priority: number): void {
  if (!Number.isFinite(priority) || priority < 0 || priority > 1) {
    throw new RangeError("Priority must be a finite number in [0, 1]");
  }
}

export {
  createEngine,
  defaultDataView,
  EngineError,
  getGraphicsCapabilities,
} from "./sdk/runtime.js";
export type {
  Engine,
  EngineOptions,
  SceneHandle,
  SceneMetrics,
  SceneOptions,
} from "./sdk/runtime.js";
