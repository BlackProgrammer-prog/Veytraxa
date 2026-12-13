import { createAnimationPlayer } from "./runtime.js";
import type { AnimationPlan } from "./runtime.js";

const maxAtlasBytes = 32 * 1024 * 1024;

export function assertCircleAtlasPlan(plan: AnimationPlan) {
  const count = plan.layers.length;
  const ticks = plan.durationTicks;
  if (!Number.isSafeInteger(ticks) || ticks < 1 || !count || count * ticks * 4 > maxAtlasBytes)
    throw new RangeError("Invalid circle atlas dimensions");
  for (const layer of plan.layers) {
    if (layer.shape !== "circle" || layer.stroke || !("value" in layer.size) ||
        !/^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(layer.fill))
      throw new TypeError("Circle atlases require unstroked circles with a fixed radius and hex fill");
  }
}

/** Encode exact sampled x/y int16 coordinates in row-major little endian. */
export function bakeCircleAtlas(plan: AnimationPlan) {
  assertCircleAtlasPlan(plan);
  const player = createAnimationPlayer(plan);
  const bytes = new ArrayBuffer(plan.layers.length * plan.durationTicks * 4);
  const output = new DataView(bytes);
  const read = (channel: AnimationPlan["layers"][number]["x"]) =>
    "value" in channel ? channel.value : player.trackValue(channel.track);
  let byte = 0;
  for (let tick = 0; tick < plan.durationTicks; tick++) {
    player.sample(tick);
    for (const layer of plan.layers) {
      output.setInt16(byte, read(layer.x), true);
      output.setInt16(byte + 2, read(layer.y), true);
      byte += 4;
    }
  }
  return bytes;
}
