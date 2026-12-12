import type { AnimationLayer, Channel, CompiledCurve } from "./model.js";

export const layerWords = 8;
export const channelTrackBase = 32768;

function color(css: string): number {
  let hex = css.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = Array.from(hex, (character) => character.repeat(2)).join("");
  }
  if (hex.length === 6) hex += "ff";
  const rgba = Number.parseInt(hex, 16);
  return (
    ((rgba & 255) << 24) |
    (((rgba >>> 8) & 255) << 16) |
    (((rgba >>> 16) & 255) << 8) |
    (rgba >>> 24)
  );
}

export function packAnimationGpu(
  tracks: readonly CompiledCurve[],
  layers: readonly AnimationLayer[],
) {
  const declarations = tracks.length * 4;
  const layerBase =
    declarations + 2 * tracks.reduce((n, track) => n + track.keys.length, 0);
  const packed = new Uint8Array(4 * (layerBase + layerWords * layers.length));
  const view = new DataView(packed.buffer);
  const write = (at: number, words: readonly number[]) =>
    words.forEach((value, i) => view.setInt32(4 * (at + i), value, true));
  let keyBase = declarations;
  for (const [i, track] of tracks.entries()) {
    write(i * 4, [
      keyBase,
      track.keys.length,
      track.uniformStep ?? 0,
      Number(track.interpolation === "linear"),
    ]);
    for (const key of track.keys) {
      write(keyBase, key);
      keyBase += 2;
    }
  }
  const encode = (channel: Channel) =>
    "value" in channel ? channel.value : channelTrackBase + channel.track;
  for (const [i, layer] of layers.entries()) {
    write(layerBase + i * layerWords, [
      encode(layer.x),
      encode(layer.y),
      encode(layer.size),
      layer.shape === "rect" ? encode(layer.height) : 0,
      color(layer.fill),
      layer.stroke ? color(layer.stroke) : 0,
      layer.strokeWidth ?? 0,
      Number(layer.shape === "circle"),
    ]);
  }
  return { packed, layerBase };
}
