import type { CompiledCurve } from "./model.js";
import { sampleCurve } from "./model.js";

export function encodeAnimationSamples(
  tracks: readonly CompiledCurve[],
  start: number,
  count: number,
) {
  const bytes = new Uint8Array(2 * count * tracks.length);
  const output = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++)
    for (const [j, curve] of tracks.entries())
      output.setInt16(
        2 * (i * tracks.length + j),
        sampleCurve(curve, start + i),
        true,
      );
  return bytes;
}
