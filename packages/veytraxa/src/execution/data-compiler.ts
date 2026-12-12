import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import {
  assertDataPlan,
  kindCode,
  pointsPerChunk,
  pointStride,
} from "./data-model.js";
import type { Bounds, DataChunk, DataPlan, DataScene } from "./data-model.js";

const sha = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const schema = new URL("../data-scene.schema.json", import.meta.url);
const templatePath = new URL("../../shaders/data-view.wgsl", import.meta.url);
let validator: { key: string; check: ValidateFunction<DataScene> } | undefined;

async function publish(path: string, bytes: Buffer) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

function artifacts(plan: DataPlan) {
  return [
    plan.shader,
    plan.ids,
    ...plan.chunks,
    ...(plan.edges ? [plan.edges] : []),
  ];
}

async function reuse(output: string, cache: string, key: string) {
  try {
    const record = JSON.parse(await readFile(cache, "utf8")) as {
      key: string;
      plan: DataPlan;
    };
    if (record.key !== key) return;
    const { plan } = record;
    assertDataPlan(plan);
    const { buildId, ...body } = plan;
    if (sha(JSON.stringify(body)) !== buildId) return;
    for (const asset of artifacts(plan)) {
      if (
        !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !new RegExp(
          `^data-(points|edges|labels|shader)-${asset.sha256}\\.(vxb|wgsl)$`,
        ).test(asset.file)
      )
        return;
      const path = resolve(output, asset.file);
      if (
        (await stat(path)).size !== asset.bytes ||
        sha(await readFile(path)) !== asset.sha256
      )
        return;
    }
    return plan;
  } catch {
    // Invalid, incomplete, or unreadable cache entries follow the original build path.
    return undefined;
  }
}

export async function compileDataScene(
  input: string,
  output: string,
  options: { readonly cache?: boolean } = {},
) {
  const start = performance.now();
  if ((await stat(input)).size > 64 * 1024 * 1024)
    throw new RangeError("Data scene input exceeds 64 MiB");
  const raw = await readFile(input);
  if (raw.length > 64 * 1024 * 1024)
    throw new RangeError("Data scene input exceeds 64 MiB");
  const sourceSha256 = sha(raw);
  const dependencyBytes = await Promise.all([
    readFile(schema),
    readFile(templatePath),
    readFile(new URL(import.meta.url)),
    readFile(new URL("./data-model.js", import.meta.url)),
    readFile(new URL(import.meta.resolve("ajv/package.json"))),
  ] as const);
  const [schemaBytes, shaderTemplate] = dependencyBytes;
  const schemaKey = sha(schemaBytes);
  const key = sha(
    JSON.stringify([
      "data-compiler-cache-v1",
      sourceSha256,
      ...dependencyBytes.map(sha),
    ]),
  );
  const hashingMs = performance.now() - start;
  const cache = resolve(output, ".data-compile-cache.json");
  const manifestPath = resolve(output, "data.json");
  const lookup = performance.now();
  const cached =
    options.cache === false ? undefined : await reuse(output, cache, key);
  const cacheLookupMs = performance.now() - lookup;

  async function finish(plan: DataPlan, hit: boolean) {
    const manifest = Buffer.from(JSON.stringify(plan));
    const present = hit
      ? await readFile(manifestPath).catch(() => undefined)
      : undefined;
    if (!present?.equals(manifest)) await publish(manifestPath, manifest);
    if (!hit && options.cache !== false)
      await publish(cache, Buffer.from(JSON.stringify({ key, plan })));
    return {
      plan,
      sourceSha256,
      sourceBytes: raw.length,
      manifestBytes: manifest.length,
      assetBytes: artifacts(plan).reduce((sum, item) => sum + item.bytes, 0),
      compileMs: performance.now() - start,
      cacheHit: hit,
      hashingMs,
      cacheLookupMs,
    };
  }
  if (cached) return finish(cached, true);
  const scene: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(raw),
  );
  if (validator?.key !== schemaKey) {
    validator = {
      key: schemaKey,
      check: new Ajv2020.Ajv2020().compile<DataScene>(
        JSON.parse(schemaBytes.toString("utf8")),
      ),
    };
  }
  const check = validator.check;
  if (!check(scene))
    throw new Error(
      `Invalid data scene: ${check.errors?.[0]?.message ?? "schema mismatch"}`,
    );
  if ((scene.kind === "graph") !== scene.edges.length > 0)
    throw new Error("Only graph scenes require edges");
  const ids = scene.points.map((point) => point[5]);
  if (new Set(ids).size !== ids.length)
    throw new Error("Duplicate data point identity");
  for (const [a, b] of scene.edges)
    if (a >= ids.length || b >= ids.length || a === b)
      throw new Error("Invalid graph endpoints");
  await mkdir(output, { recursive: true });
  async function asset(role: string, ext: string, bytes: Buffer) {
    const sha256 = sha(bytes);
    const file = `${role}-${sha256}.${ext}`;
    const path = resolve(output, file);
    // Identical-name assets have identical bytes. Reuse an existing verified artifact.
    try {
      if ((await readFile(path)).equals(bytes))
        return { file, sha256, bytes: bytes.length };
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
    }
    await publish(path, bytes);
    return { file, sha256, bytes: bytes.length };
  }
  const chunks: DataChunk[] = [];
  for (let offset = 0; offset < ids.length; offset += pointsPerChunk) {
    const points = scene.points.slice(offset, offset + pointsPerChunk);
    const bytes = Buffer.alloc(points.length * pointStride);
    const bounds: [number, number, number, number, number, number] = [
      2, -2, 2, -2, 2, -2,
    ];
    for (const [index, point] of points.entries()) {
      for (const [j, value] of point.slice(0, 5).entries()) {
        if (typeof value !== "number") throw new Error("Invalid point record");
        const packed = Math.fround(value);
        bytes.writeFloatLE(packed, index * pointStride + 4 * j);
        if (j < 3) {
          bounds[2 * j] = Math.min(bounds[2 * j] ?? 2, packed);
          bounds[2 * j + 1] = Math.max(bounds[2 * j + 1] ?? -2, packed);
        }
      }
    }
    chunks.push({
      start: offset,
      count: points.length,
      bounds: bounds as Bounds,
      ...(await asset("data-points", "vxb", bytes)),
    });
  }
  let edgeAsset;
  if (scene.edges.length) {
    const bytes = Buffer.allocUnsafe(scene.edges.length * 8);
    for (const [i, [a, b]] of scene.edges.entries()) {
      bytes.writeUInt32LE(a, i * 8);
      bytes.writeUInt32LE(b, i * 8 + 4);
    }
    edgeAsset = await asset("data-edges", "vxb", bytes);
  }
  const labels = await asset(
    "data-labels",
    "vxb",
    Buffer.from(JSON.stringify(ids)),
  );
  const shaderText = shaderTemplate
    .toString("utf8")
    .replace("DATA_SCENE_KIND", String(kindCode[scene.kind]));
  const shader = await asset("data-shader", "wgsl", Buffer.from(shaderText));
  const body = {
    format: "veytraxa-data-v1",
    kind: scene.kind,
    width: scene.width,
    height: scene.height,
    pointCount: ids.length,
    edgeCount: scene.edges.length,
    chunks,
    shader,
    ids: labels,
    ...(edgeAsset ? { edges: edgeAsset } : {}),
  } as const;
  const plan: DataPlan = { ...body, buildId: sha(JSON.stringify(body)) };
  return finish(plan, false);
}
