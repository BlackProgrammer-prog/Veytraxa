import type { AnimationAsset } from "./asset.js";
import type { AnimationTiles } from "./tiles.js";

export type Key = readonly [tick: number, value: number];
export interface Curve {
  readonly interpolation: "linear" | "step";
  readonly keys: readonly Key[];
}
export interface CompiledCurve extends Curve {
  readonly uniformStep?: number;
  readonly seekIndex?: Readonly<{ step: number; anchors: readonly number[] }>;
}

export interface Style {
  readonly id: string;
  readonly fill: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly interactive?: boolean;
}

export type Geometry<T> = Readonly<
  | { shape: "circle"; x: T; y: T; size: T }
  | { shape: "rect"; x: T; y: T; size: T; height: T }
>;

export interface AnimationSource {
  readonly schemaVersion: 1;
  readonly width: number;
  readonly height: number;
  readonly durationTicks: number;
  readonly ticksPerSecond: number;
  readonly tracks: readonly (Curve & { readonly id: string })[];
  readonly layers: readonly (Style & Geometry<number | string>)[];
}

export type Channel = Readonly<{ value: number } | { track: number }>;
export type AnimationLayer = Style & Geometry<Channel>;
export interface AnimationSegment extends AnimationAsset {
  readonly start: number;
  readonly count: number;
}

export interface AnimationPlan {
  readonly format: "veytraxa-animation-v1";
  readonly buildId: string;
  readonly width: number;
  readonly height: number;
  readonly durationTicks: number;
  readonly ticksPerSecond: number;
  readonly tracks: readonly CompiledCurve[];
  readonly layers: readonly AnimationLayer[];
  readonly baked: null | Readonly<{
    readonly file: string;
    readonly sha256: string;
    readonly bytes: number;
  }>;
  readonly gpu?: Readonly<{
    readonly layout: 1;
    readonly layerBase: number;
    readonly data: AnimationAsset;
    readonly shader: AnimationAsset;
  }>;
  readonly tiles?: AnimationTiles;
  readonly segments?: readonly AnimationSegment[];
}

export const unitsPerPixel = 16;
export const maxBakeBytes = 16 * 1024 * 1024;

export function findSegment(
  plan: AnimationPlan,
  tick: number,
): AnimationSegment | undefined {
  if (!Number.isSafeInteger(tick))
    throw new RangeError("Expected integer animation tick");
  const stride = plan.segments?.[0]?.count;
  const selected =
    ((tick % plan.durationTicks) + plan.durationTicks) % plan.durationTicks;
  const segment = stride
    ? plan.segments?.[Math.floor(selected / stride)]
    : undefined;
  return segment &&
    selected >= segment.start &&
    selected < segment.start + segment.count
    ? segment
    : undefined;
}

export function read<T>(items: readonly T[], i: number): T {
  const item = items[i];
  if (item === undefined)
    throw new RangeError("Invalid compiled animation index");
  return item;
}

export function segmentAt(
  curve: CompiledCurve,
  tick: number,
  hint?: number,
): number {
  const keys = curve.keys;
  if (curve.uniformStep !== undefined)
    return Math.floor(tick / curve.uniformStep);
  if (hint !== undefined) {
    const last = keys.length - 2;
    if (read(keys, hint)[0] <= tick && tick < read(keys, hint + 1)[0])
      return hint;
    if (
      hint < last &&
      read(keys, hint + 1)[0] <= tick &&
      tick < read(keys, hint + 2)[0]
    )
      return hint + 1;
    if (
      hint > 0 &&
      read(keys, hint - 1)[0] <= tick &&
      tick < read(keys, hint)[0]
    )
      return hint - 1;
  }
  let left = 0;
  let right = keys.length - 1;
  if (curve.seekIndex) {
    const bucket = Math.floor(tick / curve.seekIndex.step);
    left = read(curve.seekIndex.anchors, bucket);
    right = Math.min(right, read(curve.seekIndex.anchors, bucket + 1) + 1);
  }
  while (left + 1 < right) {
    const mid = Math.floor((left + right) / 2);
    if (read(keys, mid)[0] <= tick) left = mid;
    else right = mid;
  }
  return left;
}

export function sampleCurve(
  curve: CompiledCurve,
  tick: number,
  segment = segmentAt(curve, tick),
): number {
  const [a, u] = read(curve.keys, segment);
  if (curve.interpolation === "step") return u;
  const [b, v] = read(curve.keys, segment + 1);
  const duration = b - a;
  const numerator = u * (b - tick) + v * (tick - a);
  return Math.floor((numerator + duration / 2) / duration);
}
