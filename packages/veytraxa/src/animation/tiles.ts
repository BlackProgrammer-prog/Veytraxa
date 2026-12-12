import type { AnimationLayer, Channel, CompiledCurve } from "./model.js";
import { read, unitsPerPixel } from "./model.js";

export interface AnimationTiles {
  readonly step: number;
  readonly columns: number;
  readonly rows: number;
  readonly cells: readonly (readonly number[])[];
  readonly dependents: readonly (readonly number[])[];
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Integer damage enclosure for Canvas fill and centered strokes. */
export function layerBounds(
  layer: AnimationLayer,
  value: (channel: Channel) => number,
): Rect {
  const x = value(layer.x) / unitsPerPixel;
  const y = value(layer.y) / unitsPerPixel;
  const size = value(layer.size) / unitsPerPixel;
  const height =
    layer.shape === "rect" ? value(layer.height) / unitsPerPixel : size;
  const padding = (layer.strokeWidth ?? 0) / (2 * unitsPerPixel) + 2;
  const circle = layer.shape === "circle";
  return {
    left: Math.floor(x - (circle ? size : 0) - padding),
    top: Math.floor(y - (circle ? height : 0) - padding),
    right: Math.ceil(x + size + padding),
    bottom: Math.ceil(y + height + padding),
  };
}

export function clip(bounds: Rect, width: number, height: number): Rect {
  return {
    left: Math.max(0, bounds.left),
    top: Math.max(0, bounds.top),
    right: Math.min(width, bounds.right),
    bottom: Math.min(height, bounds.bottom),
  };
}

export function tileRange(bounds: Rect, step: number) {
  return {
    left: Math.floor(bounds.left / step),
    top: Math.floor(bounds.top / step),
    right: Math.ceil(bounds.right / step),
    bottom: Math.ceil(bounds.bottom / step),
  };
}

export function merge(a: Rect, b: Rect): Rect {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

export function compileAnimationTiles(
  layers: readonly AnimationLayer[],
  tracks: readonly CompiledCurve[],
  width: number,
  height: number,
): AnimationTiles | undefined {
  const step = 32;
  const columns = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const cells: number[][] = Array.from({ length: columns * rows }, () => []);
  const dependents: number[][] = tracks.map(() => []);
  const ranges = tracks.map(({ keys }) => {
    let low = Infinity,
      high = -Infinity;
    for (const [, value] of keys) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    return { low, high };
  });
  const min = (channel: Channel) =>
    "value" in channel ? channel.value : read(ranges, channel.track).low;
  const max = (channel: Channel) =>
    "value" in channel ? channel.value : read(ranges, channel.track).high;
  let memberships = 0;
  for (const [i, layer] of layers.entries()) {
    const references =
      layer.shape === "circle"
        ? [layer.x, layer.y, layer.size]
        : [layer.x, layer.y, layer.size, layer.height];
    for (const track of new Set(
      references.flatMap((channel) =>
        "track" in channel ? [channel.track] : [],
      ),
    ))
      read(dependents, track).push(i);
    // Evaluate the minimum and maximum position with the maximum extent.
    const extent =
      layer.shape === "circle"
        ? { size: { value: max(layer.size) } }
        : {
            size: { value: max(layer.size) },
            height: { value: max(layer.height) },
          };
    const enclosure = { ...layer, ...extent };
    const swept = merge(
      layerBounds(enclosure, min),
      layerBounds(enclosure, max),
    );
    const area = tileRange(clip(swept, width, height), step);
    const count =
      Math.max(0, area.right - area.left) * Math.max(0, area.bottom - area.top);
    memberships += count;
    if (memberships > 65_536) return undefined;
    for (let y = area.top; y < area.bottom; y++)
      for (let x = area.left; x < area.right; x++)
        read(cells, y * columns + x).push(i);
  }
  return { step, columns, rows, cells, dependents };
}
