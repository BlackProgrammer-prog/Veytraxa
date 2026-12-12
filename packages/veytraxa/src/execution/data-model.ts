import type { AnimationAsset } from "../animation/asset.js";

export type DataKind = "events" | "graph" | "elevation";
export type DataPoint = readonly [
  x: number,
  y: number,
  z: number,
  metric: number,
  time: number,
  id: string,
];
export type Edge = readonly [number, number];
export type DataValues = readonly [number, number, number, number, number];
export type Bounds = readonly [
  xmin: number,
  xmax: number,
  ymin: number,
  ymax: number,
  zmin: number,
  zmax: number,
];
export interface DataScene {
  readonly schemaVersion: 1;
  readonly kind: DataKind;
  readonly width: number;
  readonly height: number;
  readonly points: readonly DataPoint[];
  readonly edges: readonly Edge[];
}
export interface DataChunk extends AnimationAsset {
  readonly start: number;
  readonly count: number;
  readonly bounds: Bounds;
}
export interface DataPlan {
  readonly format: "veytraxa-data-v1";
  readonly buildId: string;
  readonly kind: DataKind;
  readonly width: number;
  readonly height: number;
  readonly pointCount: number;
  readonly edgeCount: number;
  readonly chunks: readonly DataChunk[];
  readonly edges?: AnimationAsset;
  readonly shader: AnimationAsset;
  readonly ids: AnimationAsset;
}
export interface DataView {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly min: number;
  readonly max: number;
  readonly from: number;
  readonly to: number;
  readonly selected?: number;
}
export const pointStride = 32;
export const pointsPerChunk = 4096;
export const maxDataPoints = 262144;
export const dataViewBytes = 64;
export const kindCode = { events: 0, graph: 1, elevation: 2 } as const;

export function assertDataPlan(plan: DataPlan) {
  const within = (value: number, min: number, max: number) =>
    Number.isSafeInteger(value) && value >= min && value <= max;
  if (
    plan.format !== "veytraxa-data-v1" ||
    !Object.hasOwn(kindCode, plan.kind) ||
    !within(plan.width, 32, 2048) ||
    !within(plan.height, 32, 2048) ||
    !within(plan.pointCount, 1, maxDataPoints) ||
    !within(plan.edgeCount, 0, 1000000) ||
    (plan.kind === "graph") !== plan.edgeCount > 0 ||
    Boolean(plan.edges) !== plan.edgeCount > 0 ||
    (plan.edges && plan.edges.bytes !== 8 * plan.edgeCount) ||
    !within(plan.shader.bytes, 1, 64 * 1024) ||
    !within(plan.ids.bytes, 1, 32 * 1024 * 1024) ||
    !Array.isArray(plan.chunks) ||
    plan.chunks.length !== Math.ceil(plan.pointCount / pointsPerChunk)
  )
    throw new Error("Invalid Veytraxa data plan");
  for (const [i, chunk] of plan.chunks.entries()) {
    const start = i * pointsPerChunk;
    const count = Math.min(pointsPerChunk, plan.pointCount - start);
    if (
      chunk.start !== start ||
      chunk.count !== count ||
      chunk.bytes !== count * pointStride ||
      !Array.isArray(chunk.bounds) ||
      chunk.bounds.length !== 6 ||
      chunk.bounds.some(
        (value: number, j: number) =>
          !Number.isFinite(value) ||
          Math.abs(value) > 2 ||
          (j % 2 === 1 && value < chunk.bounds[j - 1]),
      )
    )
      throw new Error("Invalid data chunk bounds or coverage");
  }
}

export function prepareDataView(
  view: DataView,
  plan: Pick<DataPlan, "width" | "height" | "pointCount">,
  output: Float32Array<ArrayBuffer>,
) {
  const { panX, panY, zoom, yaw, pitch, min, max, from, to, selected } = view;
  if (
    [panX, panY, zoom, yaw, pitch, min, max, from, to].some(
      (value) => !Number.isFinite(value) || Math.abs(value) > 1e8,
    ) ||
    zoom <= 0 ||
    zoom > 64 ||
    max < min ||
    to < from ||
    (selected !== undefined &&
      (!Number.isSafeInteger(selected) ||
        selected < 0 ||
        selected >= plan.pointCount))
  )
    throw new RangeError("Invalid data view");
  const cy = Math.cos(yaw),
    sy = Math.sin(yaw),
    cp = Math.cos(pitch),
    sp = Math.sin(pitch);
  output.set([
    zoom * cy,
    -zoom * sy,
    0,
    panX,
    zoom * cp * sy,
    zoom * cp * cy,
    zoom * sp,
    panY,
    min,
    max,
    from,
    to,
    2 / plan.width,
    2 / plan.height,
    selected ?? -1,
    0,
  ]);
  return output;
}
