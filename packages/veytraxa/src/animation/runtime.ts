import type { AnimationPlan, AnimationSegment, Channel } from "./model.js";
import { fetchAnimationAsset } from "./asset.js";
import type { AnimationAssetCache } from "./asset-cache.js";
import {
  findSegment,
  maxBakeBytes,
  read,
  sampleCurve,
  segmentAt,
  unitsPerPixel,
} from "./model.js";
export type { AnimationPlan } from "./model.js";
export { unitsPerPixel } from "./model.js";

export interface BakedAcquisitionOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly cache?: AnimationAssetCache;
}

export function boundedTick(value: number, length: number): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError("Expected integer animation tick");
  const normalized = value % length;
  return normalized < 0 ? normalized + length : normalized;
}

async function requestPayload(
  plan: AnimationPlan,
  segment: AnimationSegment,
  manifestUrl: URL,
  request: typeof fetch,
  signal: AbortSignal,
  cache?: AnimationAssetCache,
): Promise<Int16Array> {
  const { sha256, bytes, start, count } = segment;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(count) ||
    start < 0 ||
    count < 1 ||
    start + count > plan.durationTicks ||
    bytes !== 2 * plan.tracks.length * count
  )
    throw new Error("Untrusted animation asset");
  const buffer = await fetchAnimationAsset(
    segment,
    manifestUrl,
    `samples-${sha256}.bin`,
    maxBakeBytes,
    request,
    signal,
    cache,
  );
  const view = new DataView(buffer.buffer);
  const table = new Int16Array(bytes / 2);
  for (let i = 0; i < table.length; i++) table[i] = view.getInt16(i * 2, true);
  return table;
}

/** A session consumes a trusted local compiler plan and owns all mutable playback/cache state. */
export function createAnimationPlayer(
  plan: AnimationPlan,
  request: typeof fetch = globalThis.fetch,
) {
  if (
    plan.format !== "veytraxa-animation-v1" ||
    !Number.isSafeInteger(plan.durationTicks) ||
    plan.durationTicks < 1
  )
    throw new Error("Unsupported animation plan");

  const values = new Int16Array(plan.tracks.length);
  const cursors = new Uint16Array(plan.tracks.length);
  let table:
    | {
        values: Int16Array;
        segment: AnimationSegment;
        mode: "baked" | "segment";
      }
    | undefined;
  let acquisition: AbortController | undefined;
  let tick = -1;
  let offsetX = 0;
  let offsetY = 0;

  const value = (channel: Channel) =>
    "value" in channel ? channel.value : (values[channel.track] ?? 0);
  function sample(input: number): void {
    const next = boundedTick(input, plan.durationTicks);
    if (next === tick) return;
    tick = next;
    if (
      table &&
      tick >= table.segment.start &&
      tick < table.segment.start + table.segment.count
    ) {
      const start = (tick - table.segment.start) * values.length;
      for (let i = 0; i < values.length; i++)
        values[i] = table.values[start + i] ?? 0;
    } else {
      for (let i = 0; i < values.length; i++) {
        const curve = read(plan.tracks, i);
        if (curve.seekIndex) {
          const segment = segmentAt(curve, tick, cursors[i]);
          cursors[i] = segment;
          values[i] = sampleCurve(curve, tick, segment);
        } else {
          values[i] = sampleCurve(curve, tick);
        }
      }
    }
  }

  function drawLayer(ctx: CanvasRenderingContext2D, index: number): void {
    const shape = read(plan.layers, index);
    const x = value(shape.x) / unitsPerPixel + offsetX;
    const y = value(shape.y) / unitsPerPixel + offsetY;
    const size = value(shape.size) / unitsPerPixel;
    ctx.beginPath();
    if (shape.shape === "circle") ctx.arc(x, y, size, 0, 2 * Math.PI);
    else ctx.rect(x, y, size, value(shape.height) / unitsPerPixel);
    ctx.fillStyle = shape.fill;
    ctx.fill();
    if (shape.stroke && shape.strokeWidth) {
      ctx.strokeStyle = shape.stroke;
      ctx.lineWidth = shape.strokeWidth / unitsPerPixel;
      ctx.stroke();
    }
  }

  async function acquire(
    segment: AnimationSegment | undefined,
    mode: "baked" | "segment",
    manifestUrl: URL,
    options: BakedAcquisitionOptions = {},
  ): Promise<boolean> {
    const { timeoutMs = 5000, maxPayloadBytes = maxBakeBytes } = options;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 60_000 ||
      !Number.isSafeInteger(maxPayloadBytes) ||
      maxPayloadBytes < 0 ||
      !segment ||
      segment.bytes > maxPayloadBytes ||
      options.signal?.aborted
    )
      return false;
    acquisition?.abort();
    const controller = new AbortController();
    acquisition = controller;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    try {
      const candidate = await requestPayload(
        plan,
        segment,
        manifestUrl,
        request,
        signal,
        options.cache,
      );
      if (signal.aborted || acquisition !== controller) return false;
      table = { values: candidate, segment, mode };
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
      if (acquisition === controller) acquisition = undefined;
    }
  }

  sample(0);
  return {
    sample,
    get tick() {
      return tick;
    },
    get representation() {
      return table &&
        tick >= table.segment.start &&
        tick < table.segment.start + table.segment.count
        ? table.mode
        : "live";
    },
    trackValue(index: number) {
      const current = values[index];
      if (current === undefined)
        throw new RangeError("Invalid animation track");
      return current;
    },
    setOffset(x: number, y: number) {
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new RangeError("Invalid animation offset");
      offsetX = x;
      offsetY = y;
    },
    useLive() {
      acquisition?.abort();
      acquisition = undefined;
      table = undefined;
    },
    useBaked(manifestUrl: URL, options?: BakedAcquisitionOptions) {
      return acquire(
        plan.baked
          ? { ...plan.baked, start: 0, count: plan.durationTicks }
          : undefined,
        "baked",
        manifestUrl,
        options,
      );
    },
    useSegment(
      at: number,
      manifestUrl: URL,
      options?: BakedAcquisitionOptions,
    ) {
      return acquire(findSegment(plan, at), "segment", manifestUrl, options);
    },
    drawLayer,
    draw(ctx: CanvasRenderingContext2D) {
      ctx.clearRect(0, 0, plan.width, plan.height);
      for (let i = 0; i < plan.layers.length; i++) drawLayer(ctx, i);
    },
    hit(x: number, y: number): string | undefined {
      x = (x - offsetX) * unitsPerPixel;
      y = (y - offsetY) * unitsPerPixel;
      for (let i = plan.layers.length - 1; i >= 0; i--) {
        const shape = read(plan.layers, i);
        if (!shape.interactive) continue;
        const dx = x - value(shape.x);
        const dy = y - value(shape.y);
        const size = value(shape.size);
        if (
          shape.shape === "circle"
            ? dx * dx + dy * dy <= size * size
            : dx >= 0 && dx <= size && dy >= 0 && dy <= value(shape.height)
        )
          return shape.id;
      }
    },
  };
}
