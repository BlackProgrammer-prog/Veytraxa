import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import {
  baseX,
  baseY,
  chunkBytes,
  configBytes,
  groupSize,
  particleLayouts,
  particleStride,
} from "./model.js";
import type {
  ParticleExecutionPlan,
  ParticleLayout,
  ParticleScene,
  ProgressiveChunk,
} from "./model.js";

const hash = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
const schema = new URL("../execution-scene.schema.json", import.meta.url);
const templatePath = new URL("../../shaders/particles.wgsl", import.meta.url);
const validated = readFile(schema, "utf8").then((json) =>
  new Ajv2020.Ajv2020().compile<ParticleScene>(JSON.parse(json)),
);

async function publish(target: string, bytes: Uint8Array, reuse: boolean) {
  if (reuse) {
    try {
      if ((await readFile(target)).equals(bytes)) return;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
    }
  }
  const temp = `${target}.${randomUUID()}.tmp`;
  await writeFile(temp, bytes, { flag: "wx" });
  try {
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

async function asset(
  output: string,
  role: string,
  ext: string,
  bytes: Uint8Array,
  reuse: boolean,
) {
  const sha256 = hash(bytes);
  const file = `${role}-${sha256}.${ext}`;
  await publish(resolve(output, file), bytes, reuse);
  return { file, sha256, bytes: bytes.byteLength };
}

export async function compileParticleScene(
  input: string,
  output: string,
  layout: ParticleLayout = "procedural",
) {
  const start = performance.now();
  if (!particleLayouts.includes(layout))
    throw new Error("Unsupported particle layout");
  if ((await stat(input)).size > 64 * 1024)
    throw new RangeError("Particle scene description is too large");
  const sourceBytes = await readFile(input);
  const candidate: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes),
  );
  const validate = await validated;
  if (!validate(candidate))
    throw new Error(
      `Invalid particle scene: ${validate.errors?.[0]?.message ?? "schema mismatch"}`,
    );
  const scene = candidate;
  const count = scene.system.count;
  const positionBytes = particleStride * count;
  const reuse = (await mkdir(output, { recursive: true })) === undefined;

  const config = Buffer.alloc(configBytes);
  for (const [i, value] of [
    1,
    scene.width,
    scene.height,
    count,
    scene.ticksPerSecond,
    scene.durationTicks,
    groupSize,
    particleStride,
  ].entries())
    config.writeUInt32LE(value, 4 * i);
  const parameters = await asset(output, "parameters", "vxb", config, reuse);
  const template = await readFile(templatePath, "utf8");
  const source = template.replace(
    "PARTICLE_LAYOUT",
    String(particleLayouts.indexOf(layout)),
  );
  const shader = await asset(
    output,
    "particles",
    "wgsl",
    Buffer.from(source),
    reuse,
  );

  const chunks: ProgressiveChunk[] = [];
  if (layout !== "procedural") {
    for (let offset = 0; offset < positionBytes; offset += chunkBytes) {
      const bytes = Buffer.allocUnsafe(
        Math.min(chunkBytes, positionBytes - offset),
      );
      for (let j = 0; j < bytes.length; j += 4) {
        const word = (offset + j) / 4;
        const x = layout === "packed-aos" ? word % 2 === 0 : word < count;
        const index =
          layout === "packed-aos" ? Math.floor(word / 2) : word % count;
        bytes.writeUInt32LE(
          x ? baseX(index, scene.width) : baseY(index, scene.height),
          j,
        );
      }
      chunks.push({
        offset,
        ...(await asset(output, "positions", "vxb", bytes, reuse)),
      });
    }
  }
  const normalized = {
    format: "veytraxa-particle-execution-v1",
    scene,
    data: { kind: "InstanceBatch", layout, count, positionBytes },
    compute: {
      kind: "ComputeDispatch",
      entry: "update",
      workgroupSize: groupSize,
    },
    render: {
      kind: "RenderPass",
      vertex: "vertex",
      fragment: "fragment",
      verticesPerInstance: 6,
    },
    resources: { parameters, shader, chunks },
  } as const;
  const plan: ParticleExecutionPlan = {
    ...normalized,
    buildId: hash(JSON.stringify(normalized)),
  };
  const manifest = JSON.stringify(plan);
  await publish(
    resolve(output, "execution.json"),
    Buffer.from(manifest),
    reuse,
  );
  return {
    plan,
    sourceBytes: sourceBytes.length,
    sourceSha256: hash(sourceBytes),
    manifestBytes: Buffer.byteLength(manifest),
    artifactBytes:
      parameters.bytes +
      shader.bytes +
      chunks.reduce((value, chunk) => value + chunk.bytes, 0),
    elapsedMs: performance.now() - start,
  };
}
