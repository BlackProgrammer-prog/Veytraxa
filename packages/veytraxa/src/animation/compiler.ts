import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { packAnimationGpu } from "./gpu-layout.js";
import type {
  AnimationLayer,
  AnimationPlan,
  AnimationSource,
  AnimationSegment,
  Channel,
  CompiledCurve,
  Curve,
  Key,
} from "./model.js";
import { maxBakeBytes, read } from "./model.js";
import { encodeAnimationSamples } from "./samples.js";
import { compileAnimationTiles } from "./tiles.js";

const animationSchema = new URL("../animation-ir.schema.json", import.meta.url);
const hash = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");
const maxKeys = 262_144;
const maxInputBytes = 16 * 1024 * 1024;
let validate: ReturnType<typeof makeValidator> | undefined;

function makeValidator(schema: unknown) {
  const ajv = new Ajv2020.Ajv2020({ allErrors: false, strictRequired: false });
  if (typeof schema !== "object" || schema === null)
    throw new TypeError("Invalid compiler schema");
  return ajv.compile<AnimationSource>(schema);
}

function simplify(curve: Curve): Curve {
  const keys: Key[] = [];
  for (const point of curve.keys) {
    if (curve.interpolation === "step") {
      const previous = keys.at(-1);
      if (previous?.[1] !== point[1] || point === curve.keys.at(-1))
        keys.push(point);
      continue;
    }
    while (keys.length >= 2) {
      const [x, u] = read(keys, keys.length - 2);
      const [y, v] = read(keys, keys.length - 1);
      const [z, w] = point;
      if ((v - u) * (z - y) !== (w - v) * (y - x)) break;
      keys.pop();
    }
    keys.push(point);
  }
  return { interpolation: curve.interpolation, keys };
}

export interface AnimationCompileOptions {
  readonly optimize?: boolean;
  readonly bakeByteBudget?: number;
  readonly profile?: "balanced" | "runtime" | "size" | "legacy" | "device";
  readonly deployment?: "bandwidth-limited" | "seek-heavy";
  readonly gpu?: boolean;
  readonly dirtyTiles?: boolean;
  readonly segmentTicks?: number;
}

function regular(curve: Curve): CompiledCurve {
  const step = read(curve.keys, 1)[0];
  return curve.keys.every(([tick], i) => tick === i * step)
    ? { ...curve, uniformStep: step }
    : curve;
}

function indexCurve(curve: CompiledCurve, duration: number): CompiledCurve {
  if (curve.uniformStep !== undefined || curve.keys.length < 32) return curve;
  const step = Math.max(4, Math.ceil(duration / 32));
  const anchors: number[] = [];
  let segment = 0;
  for (let bucket = 0; bucket <= Math.ceil(duration / step); bucket++) {
    while (
      segment < curve.keys.length - 2 &&
      read(curve.keys, segment + 1)[0] <= bucket * step
    )
      segment++;
    anchors.push(segment);
  }
  if (
    anchors
      .slice(1)
      .some(
        (anchor, i) => anchor - read(anchors, i) >= (curve.keys.length - 1) / 2,
      )
  )
    return curve;
  return { ...curve, seekIndex: { step, anchors } };
}

function cost(curve: CompiledCurve) {
  let span = curve.keys.length - 1;
  if (curve.seekIndex) {
    const { anchors } = curve.seekIndex;
    span = anchors
      .slice(1)
      .reduce(
        (max, anchor, i) => Math.max(max, anchor - read(anchors, i) + 1),
        1,
      );
  }
  return {
    curve,
    bytes: JSON.stringify(curve).length,
    comparisons:
      curve.uniformStep === undefined ? Math.ceil(Math.log2(span)) : 0,
  };
}

function chooseCurve(
  original: CompiledCurve,
  reduced: CompiledCurve,
  duration: number,
  profile: "size" | "runtime" | "balanced",
) {
  const candidates = [original, reduced, indexCurve(reduced, duration)].map(
    cost,
  );
  const frontier = candidates.filter(
    (option, index) =>
      !candidates.some(
        (other, i) =>
          other.bytes <= option.bytes &&
          other.comparisons <= option.comparisons &&
          (other.bytes < option.bytes ||
            other.comparisons < option.comparisons ||
            i < index),
      ),
  );
  const bySize = frontier
    .slice()
    .sort((a, b) => a.bytes - b.bytes || a.comparisons - b.comparisons);
  const smallest = read(bySize, 0);
  const fastest = read(
    frontier
      .slice()
      .sort((a, b) => a.comparisons - b.comparisons || a.bytes - b.bytes),
    0,
  );
  const selected =
    profile === "size"
      ? smallest
      : profile === "runtime" ||
          original.uniformStep !== undefined ||
          fastest.bytes <= smallest.bytes * 1.1
        ? fastest
        : smallest;
  return { ...selected, alternatives: frontier.length };
}

export async function buildAnimation(
  input: unknown,
  options: AnimationCompileOptions = {},
) {
  const test = (validate ??= makeValidator(
    JSON.parse(await readFile(animationSchema, "utf8")),
  ));
  if (!test(input)) {
    const issue = test.errors?.[0];
    throw new TypeError(
      `Invalid animation IR at ${issue?.instancePath || "/"}: ${issue?.message ?? "schema mismatch"}`,
    );
  }
  const budget = options.bakeByteBudget ?? 0;
  const segmentTicks = options.segmentTicks ?? 0;
  if (
    !Number.isSafeInteger(segmentTicks) ||
    (segmentTicks !== 0 && (segmentTicks < 8 || segmentTicks > 1024))
  )
    throw new RangeError("Invalid sampled segment length");
  const requested = options.profile ?? "balanced";
  if (
    !["balanced", "runtime", "size", "legacy", "device"].includes(requested) ||
    (requested === "device" &&
      !["bandwidth-limited", "seek-heavy"].includes(options.deployment ?? ""))
  )
    throw new Error("Unsupported track compilation profile");
  const profile =
    requested === "device"
      ? options.deployment === "bandwidth-limited"
        ? "size"
        : "runtime"
      : requested;
  if (!Number.isSafeInteger(budget) || budget < 0 || budget > maxBakeBytes)
    throw new RangeError("Invalid animation bake byte budget");

  const source = new Map<string, Curve>();
  const signedTracks = new Set<string>();
  let totalKeys = 0;
  for (const { id, interpolation, keys: inputKeys } of input.tracks) {
    if (source.has(id)) throw new Error(`Duplicate track ${id}`);
    const keys = inputKeys.map(([tick, value]) => [tick, value] as const);
    totalKeys += keys.length;
    if (totalKeys > maxKeys)
      throw new RangeError("Animation keyframe cap exceeded");
    if (
      keys[0]?.[0] !== 0 ||
      keys.at(-1)?.[0] !== input.durationTicks ||
      keys.some(([tick], i) => i > 0 && tick <= read(keys, i - 1)[0])
    )
      throw new Error(`Invalid key ordering or endpoint in ${id}`);
    source.set(id, { interpolation, keys });
    if (keys.some(([, value]) => value < 0)) signedTracks.add(id);
  }

  const trackIndex = new Map<string, Channel>();
  const contents = new Map<string, number>();
  const tracks: CompiledCurve[] = [];
  const durationTicks = input.durationTicks;
  let preservedUniform = 0;
  let frontierCandidates = 0;
  let selectedCurveBytes = 0;
  let worstSeekComparisons = 0;
  function channel(value: number | string, nonnegative = false): Channel {
    if (typeof value === "number") {
      if (nonnegative && value < 0)
        throw new RangeError("Negative shape extent");
      return { value };
    }
    const original = source.get(value);
    if (!original) throw new Error(`Unknown track ${value}`);
    if (nonnegative && signedTracks.has(value))
      throw new RangeError(`Negative shape extent in ${value}`);
    const existing = trackIndex.get(value);
    if (existing) return existing;
    const curve = options.optimize === false ? original : simplify(original);
    const first = read(curve.keys, 0)[1];
    let compiled: Channel;
    if (
      options.optimize !== false &&
      curve.keys.every(([, v]) => v === first)
    ) {
      compiled = { value: first };
    } else {
      const key = options.optimize === false ? value : JSON.stringify(curve);
      let index = contents.get(key);
      if (index === undefined) {
        index = tracks.length;
        contents.set(key, index);
        const reduced = regular(curve);
        const originalGrid = regular(original);
        const selected =
          options.optimize === false || profile === "legacy"
            ? { ...cost(reduced), alternatives: 1 }
            : chooseCurve(originalGrid, reduced, durationTicks, profile);
        if (
          selected.curve === originalGrid &&
          originalGrid.uniformStep !== undefined &&
          reduced.uniformStep === undefined
        )
          preservedUniform++;
        frontierCandidates += selected.alternatives;
        selectedCurveBytes += selected.bytes;
        worstSeekComparisons = Math.max(
          worstSeekComparisons,
          selected.comparisons,
        );
        tracks.push(selected.curve);
      }
      compiled = { track: index };
    }
    trackIndex.set(value, compiled);
    return compiled;
  }

  const layerIds = new Set<string>();
  const layers = input.layers.map(
    ({
      id,
      shape,
      x,
      y,
      size,
      fill,
      stroke,
      strokeWidth,
      interactive,
      ...rest
    }): AnimationLayer => {
      if (layerIds.has(id)) throw new Error(`Duplicate layer ${id}`);
      layerIds.add(id);
      const common = {
        id,
        x: channel(x),
        y: channel(y),
        size: channel(size, true),
        fill,
        ...(stroke !== undefined && strokeWidth !== undefined
          ? { stroke, strokeWidth }
          : {}),
        ...(interactive !== undefined ? { interactive } : {}),
      };
      if (shape === "circle") return { ...common, shape };
      if (!("height" in rest))
        throw new Error(`Missing rectangle height for ${id}`);
      return { ...common, shape, height: channel(rest.height, true) };
    },
  );
  const bytes =
    tracks.length * input.durationTicks * Int16Array.BYTES_PER_ELEMENT;
  let baked: AnimationPlan["baked"] = null;
  let payload: Uint8Array | undefined;
  const segmentPayloads = new Map<string, Uint8Array>();
  const segments: AnimationSegment[] = [];
  function sampleRange(start: number, count: number) {
    const bytes = encodeAnimationSamples(tracks, start, count);
    const sha256 = hash(bytes);
    return {
      payload: bytes,
      asset: { file: `samples-${sha256}.bin`, sha256, bytes: bytes.length },
    };
  }
  if (bytes > 0 && bytes <= budget) {
    if (segmentTicks) {
      if (Math.ceil(durationTicks / segmentTicks) > 1024)
        throw new RangeError("Too many sampled segments");
      for (let start = 0; start < durationTicks; start += segmentTicks) {
        const count = Math.min(segmentTicks, durationTicks - start);
        const segment = sampleRange(start, count);
        segmentPayloads.set(segment.asset.file, segment.payload);
        segments.push({ ...segment.asset, start, count });
      }
    } else {
      const whole = sampleRange(0, durationTicks);
      baked = whole.asset;
      payload = whole.payload;
    }
  }
  const graphics = options.gpu ? packAnimationGpu(tracks, layers) : undefined;
  let gpu: AnimationPlan["gpu"];
  let shader: Uint8Array | undefined;
  if (graphics) {
    shader = await readFile(
      new URL("../../shaders/animation.wgsl", import.meta.url),
    );
    const dataHash = hash(graphics.packed);
    const shaderHash = hash(shader);
    gpu = {
      layout: 1,
      layerBase: graphics.layerBase,
      data: {
        file: `gpu-${dataHash}.bin`,
        bytes: graphics.packed.length,
        sha256: dataHash,
      },
      shader: {
        file: `animation-${shaderHash}.wgsl`,
        bytes: shader.length,
        sha256: shaderHash,
      },
    };
  }
  const tiles = options.dirtyTiles
    ? compileAnimationTiles(layers, tracks, input.width, input.height)
    : undefined;
  const body = {
    format: "veytraxa-animation-v1" as const,
    width: input.width,
    height: input.height,
    durationTicks: input.durationTicks,
    ticksPerSecond: input.ticksPerSecond,
    layers,
    tracks,
    baked,
    ...(gpu ? { gpu } : {}),
    ...(tiles ? { tiles } : {}),
    ...(segments.length ? { segments } : {}),
  };
  const plan: AnimationPlan = { ...body, buildId: hash(JSON.stringify(body)) };
  return {
    plan,
    payload,
    graphics: graphics?.packed,
    shader,
    segmentPayloads,
    selection: {
      profile: options.optimize === false ? "raw" : profile,
      preservedUniform,
      frontierCandidates,
      selectedCurveBytes,
      worstSeekComparisons,
      directTracks: tracks.filter((item) => item.uniformStep !== undefined)
        .length,
      indexedTracks: tracks.filter((item) => item.seekIndex !== undefined)
        .length,
    },
    stats: {
      inputTracks: source.size,
      outputTracks: tracks.length,
      inputKeys: totalKeys,
      outputKeys: tracks.reduce((n, track) => n + track.keys.length, 0),
      bakedBytes: baked?.bytes ?? 0,
    },
  };
}

async function publish(
  path: string,
  value: string | Uint8Array,
): Promise<void> {
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(staging, value, { flag: "wx" });
    await rename(staging, path);
  } finally {
    await rm(staging, { force: true });
  }
}

export async function compileAnimation(
  source: string,
  out: string,
  options: AnimationCompileOptions = {},
) {
  const start = performance.now();
  const encoded = await readFile(source);
  if (encoded.length > maxInputBytes)
    throw new RangeError("Animation source byte cap exceeded");
  const result = await buildAnimation(
    JSON.parse(encoded.toString("utf8")),
    options,
  );
  await mkdir(out, { recursive: true });
  if (result.plan.baked && result.payload)
    await publish(resolve(out, result.plan.baked.file), result.payload);
  for (const [name, bytes] of result.segmentPayloads)
    await publish(resolve(out, name), bytes);
  if (result.plan.gpu && result.graphics && result.shader) {
    await publish(resolve(out, result.plan.gpu.data.file), result.graphics);
    await publish(resolve(out, result.plan.gpu.shader.file), result.shader);
  }
  const manifest = JSON.stringify(result.plan);
  await publish(resolve(out, "animation.json"), manifest);
  return {
    plan: result.plan,
    stats: result.stats,
    selection: result.selection,
    manifestBytes: Buffer.byteLength(manifest),
    elapsedMs: performance.now() - start,
  };
}
