import type { AnimationAsset } from "../animation/asset.js";

export type ParticleLayout = "procedural" | "packed-aos" | "packed-soa";
export const maxParticles = 1_000_000;
export const particleStride = 8;
export const configBytes = 32;
export const chunkBytes = 512 * 1024;
export const groupSize = 256;

export interface ParticleScene {
  readonly schemaVersion: 1;
  readonly width: number;
  readonly height: number;
  readonly ticksPerSecond: number;
  readonly durationTicks: number;
  readonly system: {
    readonly kind: "ParticleSystem";
    readonly id: string;
    readonly count: number;
    readonly motion: "periodic-grid-v1";
  };
}

export interface ProgressiveChunk extends AnimationAsset {
  readonly offset: number;
}

export interface ParticleExecutionPlan {
  readonly format: "veytraxa-particle-execution-v1";
  readonly buildId: string;
  readonly scene: ParticleScene;
  readonly data: {
    readonly kind: "InstanceBatch";
    readonly layout: ParticleLayout;
    readonly count: number;
    readonly positionBytes: number;
  };
  readonly compute: {
    readonly kind: "ComputeDispatch";
    readonly entry: "update";
    readonly workgroupSize: 256;
  };
  readonly render: {
    readonly kind: "RenderPass";
    readonly vertex: "vertex";
    readonly fragment: "fragment";
    readonly verticesPerInstance: 6;
  };
  readonly resources: {
    readonly parameters: AnimationAsset;
    readonly shader: AnimationAsset;
    readonly chunks: readonly ProgressiveChunk[];
  };
}

export const particleLayouts = [
  "procedural",
  "packed-aos",
  "packed-soa",
] as const;

export function baseX(index: number, width: number) {
  return (index * 197 + (index >>> 4)) % (width - 16);
}

export function baseY(index: number, height: number) {
  return (index * 419 + (index >>> 6)) % (height - 16);
}

export function sampleParticle(
  plan: ParticleExecutionPlan,
  id: string,
  tick: number,
  changed: number,
) {
  const { scene } = plan;
  if (!id.startsWith(scene.system.id + ":")) return undefined;
  const suffix = id.slice(scene.system.id.length + 1);
  if (!/^(0|[1-9][0-9]{0,6})$/.test(suffix)) return undefined;
  const i = Number(suffix);
  if (
    i >= scene.system.count ||
    !Number.isSafeInteger(tick) ||
    !Number.isSafeInteger(changed) ||
    changed < 0 ||
    changed > scene.system.count
  )
    return undefined;
  const normalized =
    ((tick % scene.durationTicks) + scene.durationTicks) % scene.durationTicks;
  return {
    index: i,
    x: baseX(i, scene.width) + (i < changed ? normalized % 5 : 0),
    y: baseY(i, scene.height),
  };
}

const integer = (value: number, min: number, max: number) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

export function assertExecutionPlan(plan: ParticleExecutionPlan) {
  const { scene, data, resources, compute, render } = plan;
  const count = scene?.system?.count;
  if (
    plan.format !== "veytraxa-particle-execution-v1" ||
    !/^[a-f0-9]{64}$/.test(plan.buildId) ||
    scene?.schemaVersion !== 1 ||
    scene.system?.kind !== "ParticleSystem" ||
    scene.system?.motion !== "periodic-grid-v1" ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(scene.system?.id ?? "") ||
    !integer(scene.width, 32, 8192) ||
    !integer(scene.height, 32, 8192) ||
    !integer(scene.ticksPerSecond, 1, 240) ||
    !integer(scene.durationTicks, 1, 65535) ||
    !integer(count, 1, maxParticles) ||
    data?.kind !== "InstanceBatch" ||
    data.count !== count ||
    data.positionBytes !== particleStride * count ||
    !particleLayouts.includes(data.layout) ||
    compute?.kind !== "ComputeDispatch" ||
    compute.entry !== "update" ||
    compute.workgroupSize !== groupSize ||
    render?.kind !== "RenderPass" ||
    render.vertex !== "vertex" ||
    render.fragment !== "fragment" ||
    render.verticesPerInstance !== 6 ||
    resources?.parameters?.bytes !== configBytes ||
    !integer(resources?.shader?.bytes, 1, 64 * 1024) ||
    !Array.isArray(resources?.chunks) ||
    resources.chunks.length !==
      (data.layout === "procedural"
        ? 0
        : Math.ceil(data.positionBytes / chunkBytes))
  )
    throw new Error("Incompatible Veytraxa particle execution plan");
  for (const [index, chunk] of resources.chunks.entries()) {
    const offset = index * chunkBytes;
    if (
      chunk.offset !== offset ||
      chunk.bytes !== Math.min(chunkBytes, data.positionBytes - offset)
    )
      throw new Error("Invalid progressive chunk coverage");
  }
}
