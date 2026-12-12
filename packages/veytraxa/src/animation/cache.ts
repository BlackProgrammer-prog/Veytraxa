import type { AnimationPlan, Channel } from "./model.js";
import { read } from "./model.js";
import { createAnimationPlayer } from "./runtime.js";
import type { Rect } from "./tiles.js";
import { clip, layerBounds, merge, tileRange } from "./tiles.js";

export interface DamageOptions {
  readonly maximumAreaFraction?: number;
  readonly maxScratchBytes?: number;
}

/** Owns the Canvas backing image. Applications call invalidate after external writes or resets. */
export function createCachedAnimationRenderer(
  plan: AnimationPlan,
  ctx: CanvasRenderingContext2D,
  options: DamageOptions = {},
) {
  const ratio = options.maximumAreaFraction ?? 0.6;
  const maxScratchBytes = options.maxScratchBytes ?? 4 * 1024 * 1024;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1)
    throw new RangeError("Invalid damage size limit");
  if (!Number.isSafeInteger(maxScratchBytes) || maxScratchBytes < 0)
    throw new RangeError("Invalid scratch byte limit");
  const player = createAnimationPlayer(plan);
  const previous = new Int16Array(plan.tracks.length);
  const changed = new Set<number>();
  const visible = new Set<number>();
  const oldValue = (channel: Channel) =>
    "value" in channel ? channel.value : (previous[channel.track] ?? 0);
  const newValue = (channel: Channel) =>
    "value" in channel ? channel.value : player.trackValue(channel.track);
  let frameValid = false;
  let originX = 0,
    originY = 0;
  const scratchBytes = 4 * plan.width * plan.height;
  const tiles = scratchBytes <= maxScratchBytes ? plan.tiles : undefined;
  let scratch: CanvasRenderingContext2D | undefined;
  const metrics = { full: 0, partial: 0, reused: 0, drawnLayers: 0 };
  function full() {
    player.draw(ctx);
    metrics.full++;
    metrics.drawnLayers += plan.layers.length;
  }
  return {
    useSegment: player.useSegment,
    useLive: player.useLive,
    get representation() {
      return player.representation;
    },
    invalidate() {
      frameValid = false;
    },
    setOffset(x: number, y: number) {
      player.setOffset(x, y);
      if (x !== originX || y !== originY) frameValid = false;
      originX = x;
      originY = y;
    },
    hit(x: number, y: number) {
      return player.hit(x, y);
    },
    stats() {
      return { ...metrics };
    },
    draw(tick: number, forceFull = false) {
      if (ctx.canvas.width !== plan.width || ctx.canvas.height !== plan.height)
        throw new Error("Canvas dimensions must match the animation plan");
      player.sample(tick);
      changed.clear();
      let dynamic = false;
      for (let i = 0; !forceFull && frameValid && i < previous.length; i++) {
        if (previous[i] === player.trackValue(i)) continue;
        dynamic = true;
        for (const layer of tiles?.dependents[i] ?? []) changed.add(layer);
      }
      if (forceFull || !frameValid) full();
      else if (!dynamic) metrics.reused++;
      else if (!tiles || originX !== 0 || originY !== 0) full();
      else {
        let damage: Rect | undefined;
        for (const i of changed) {
          const layer = read(plan.layers, i);
          const bounds = merge(
            layerBounds(layer, oldValue),
            layerBounds(layer, newValue),
          );
          damage = damage ? merge(damage, bounds) : bounds;
        }
        const rect = damage && clip(damage, plan.width, plan.height);
        if (!rect || rect.right <= rect.left || rect.bottom <= rect.top)
          metrics.reused++;
        else if (
          (rect.right - rect.left) * (rect.bottom - rect.top) >
          ratio * plan.width * plan.height
        )
          full();
        else {
          const area = tileRange(rect, tiles.step);
          visible.clear();
          for (let y = area.top; y < area.bottom; y++)
            for (let x = area.left; x < area.right; x++)
              for (const i of read(tiles.cells, y * tiles.columns + x))
                visible.add(i);
          const ordered = [...visible].sort((a, b) => a - b);
          if (!scratch) {
            const canvas = ctx.canvas.ownerDocument.createElement("canvas");
            canvas.width = plan.width;
            canvas.height = plan.height;
            scratch =
              canvas.getContext("2d", ctx.getContextAttributes()) ?? undefined;
          }
          if (!scratch) full();
          else {
            // Rasterize complete primitives. A different clip can change Canvas edge coverage.
            const { left, top, right, bottom } = rect;
            const width = right - left;
            const height = bottom - top;
            scratch.clearRect(left, top, width, height);
            for (const i of ordered) player.drawLayer(scratch, i);
            ctx.clearRect(left, top, width, height);
            ctx.drawImage(
              scratch.canvas,
              left,
              top,
              width,
              height,
              left,
              top,
              width,
              height,
            );
            metrics.partial++;
            metrics.drawnLayers += ordered.length;
          }
        }
      }
      for (let i = 0; i < previous.length; i++)
        previous[i] = player.trackValue(i);
      frameValid = true;
    },
  };
}
