import type { AnimationAsset } from "./asset.js";
import type { AnimationPlan } from "./model.js";
import { findSegment } from "./model.js";

export type AnimationMode = "live" | "baked" | "segment" | "webgpu";

export interface AnimationObservation {
  /** Benchmarked wall time per frame and one-time decode/preparation costs. */
  readonly liveMs: number;
  readonly framesAhead: number;
  readonly frameMs?: Partial<Record<Exclude<AnimationMode, "live">, number>>;
  readonly setupMs?: Partial<Record<Exclude<AnimationMode, "live">, number>>;
  readonly bytesPerMs?: number;
  readonly roundTripMs?: number;
  readonly optionallyFetch: boolean;
  readonly saveData?: boolean;
  readonly preferReducedMotion?: boolean;
  readonly optionalTransferBytes: number;
  readonly optionalMemoryBytes: number;
  readonly gpuAvailable?: boolean;
  readonly requireCanvasPixels?: boolean;
  readonly residentHashes?: ReadonlySet<string>;
}

export interface AnimationChoice {
  readonly mode: AnimationMode;
  readonly assets: readonly AnimationAsset[];
  readonly acquisitionBytes: number;
  readonly estimatedMs: number;
  readonly identity: string;
}

const valid = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Assess a small compiler-generated action set. Call on the control path, not every frame. */
export function eligibleAnimationChoices(
  plan: AnimationPlan,
  tick: number,
  observation: AnimationObservation,
): AnimationChoice[] {
  const { framesAhead, liveMs } = observation;
  const live =
    valid(liveMs) && valid(framesAhead) ? liveMs * framesAhead : Infinity;
  const choices: AnimationChoice[] = [
    {
      mode: "live",
      assets: [],
      acquisitionBytes: 0,
      estimatedMs: live,
      identity: "live",
    },
  ];
  if (
    !Number.isFinite(live) ||
    framesAhead < 1 ||
    observation.preferReducedMotion ||
    !valid(observation.optionalTransferBytes) ||
    !valid(observation.optionalMemoryBytes)
  )
    return choices;
  const current = findSegment(plan, tick);
  const admit = (
    mode: Exclude<AnimationMode, "live">,
    assets: readonly AnimationAsset[],
    memory: number,
    frames: number,
  ) => {
    const sample = observation.frameMs?.[mode];
    const setup = observation.setupMs?.[mode];
    if (
      sample === undefined ||
      setup === undefined ||
      !valid(sample) ||
      !valid(setup) ||
      !(memory <= observation.optionalMemoryBytes) ||
      !valid(memory)
    )
      return;
    const pending = assets.filter(
      ({ sha256 }) => !observation.residentHashes?.has(sha256),
    );
    const bytes = pending.reduce((sum, asset) => sum + asset.bytes, 0);
    if (!(bytes <= observation.optionalTransferBytes)) return;
    const speed = observation.bytesPerMs;
    const rtt = observation.roundTripMs;
    if (
      bytes &&
      (!observation.optionallyFetch ||
        observation.saveData ||
        !valid(speed) ||
        !speed ||
        !valid(rtt))
    )
      return;
    // Keep decode/prepare and network costs explicit even with a verified byte-cache hit.
    const overhead =
      setup + (bytes ? bytes / (speed ?? 1) + (rtt ?? 0) * pending.length : 0);
    const estimatedMs =
      overhead + sample * frames + liveMs * (framesAhead - frames);
    if (!Number.isFinite(estimatedMs)) return;
    choices.push({
      mode,
      assets,
      acquisitionBytes: bytes,
      estimatedMs,
      identity: `${mode}:${assets.map(({ sha256 }) => sha256).join(",")}${mode === "segment" ? `:${current?.start}` : ""}`,
    });
  };
  if (plan.baked)
    admit("baked", [plan.baked], 2 * plan.baked.bytes, framesAhead);
  if (current) {
    const normalized =
      ((tick % plan.durationTicks) + plan.durationTicks) % plan.durationTicks;
    admit(
      "segment",
      [current],
      2 * current.bytes,
      Math.min(framesAhead, current.start + current.count - normalized),
    );
  }
  if (
    plan.gpu &&
    observation.gpuAvailable &&
    observation.requireCanvasPixels === false
  )
    admit(
      "webgpu",
      [plan.gpu.data, plan.gpu.shader],
      2 * plan.gpu.data.bytes +
        plan.gpu.shader.bytes +
        4 * plan.tracks.length +
        32,
      framesAhead,
    );
  return choices;
}

export function createAnimationPlanController(
  plan: AnimationPlan,
  options: Readonly<{
    readonly now?: () => number;
    readonly minResidencyMs?: number;
    readonly minBenefitMs?: number;
  }> = {},
) {
  const now = options.now ?? (() => performance.now());
  const minResidencyMs = options.minResidencyMs ?? 500;
  const minBenefitMs = options.minBenefitMs ?? 0.5;
  if (!valid(minResidencyMs) || !valid(minBenefitMs))
    throw new RangeError("Invalid animation hysteresis");
  let previous = "live";
  let since = -Infinity;
  return (tick: number, observation: AnimationObservation) => {
    const choices = eligibleAnimationChoices(plan, tick, observation);
    const current = choices.find(({ identity }) => identity === previous);
    const choice = choices.reduce((a, b) =>
      a.estimatedMs <= b.estimatedMs ? a : b,
    );
    const time = now();
    if (
      current &&
      current.identity !== choice.identity &&
      (time - since < minResidencyMs ||
        current.estimatedMs - choice.estimatedMs < minBenefitMs)
    )
      return current;
    if (previous !== choice.identity) {
      previous = choice.identity;
      since = time;
    }
    return choice;
  };
}
