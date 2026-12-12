import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, relative, resolve, extname, dirname } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { createManifestValidator } from "./compiler.js";

type Resource = {
  id: string;
  kind: string;
  file: string;
  dependsOn: string[];
  estimatedGpuBytes: number;
  decodedBytes?: number;
};
type Variant = {
  id: string;
  strategy: string;
  quality: number;
  capabilities: string[];
  requiresFeatures: string[];
  resourceIds: string[];
  costProfileId: string | null;
  renderer: Record<string, unknown>;
};
type Scene = {
  id: string;
  priority: number;
  minimumCapabilities: string[];
  fallbackVariantId: string;
  variants: Variant[];
};
type Edge = {
  id: string;
  sceneId: string;
  from: string;
  to: string;
  extraResourceIds: string[];
  stateAdapterId: string;
  transitionCostProfileId: string | null;
};
type Profile = Record<string, unknown>;
type Declaration = {
  resources: Resource[];
  scenes: Scene[];
  transitionRules: Edge[];
  costProfiles: Record<string, Profile>;
};
type Asset = Omit<Resource, "file"> & {
  url: string;
  sha256: string;
  compressedBytesEstimate: number;
  decodedBytes: number;
};

const hash = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const byId = <T extends { id: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)));
const canonical = (value: unknown): string =>
  JSON.stringify(
    value,
    (_key, item: unknown) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([a], [b]) =>
              a < b ? -1 : Number(a > b),
            ),
          )
        : item,
    2,
  ) + "\n";
const extensions: Record<string, string[]> = {
  js: [".js"],
  wasm: [".wasm"],
  wgsl: [".wgsl"],
  geometry: [".bin"],
  texture: [".bin", ".png"],
  preview: [".png", ".webp", ".avif"],
  other: [".bin"],
  css: [".css"],
};

function profileNoWorse(
  a: string | null,
  b: string | null,
  profiles: Declaration["costProfiles"],
) {
  const better = a === null ? undefined : profiles[a];
  const worse = b === null ? undefined : profiles[b];
  if (
    !better ||
    !worse ||
    better.confidence !== "calibrated" ||
    worse.confidence !== "calibrated" ||
    better.deviceClass !== worse.deviceClass
  )
    return false;
  return [
    "frameP95Ms",
    "steadyPowerW",
    "setupEnergyJ",
    "prepareSeconds",
    "switchSeconds",
    "peakExtraBytes",
  ].every((key) => {
    const x = better[key];
    const y = worse[key];
    return typeof x === "number" && typeof y === "number" && x <= y;
  });
}

function prune(
  scene: Scene,
  edges: Edge[],
  profiles: Declaration["costProfiles"],
  closure: (roots: string[]) => Set<string>,
): Variant[] {
  return scene.variants.filter((candidate) => {
    // Explicit transitions are preserved until equivalence of their costs and state adapters is established.
    if (
      candidate.id === scene.fallbackVariantId ||
      edges.some((e) => e.from === candidate.id || e.to === candidate.id)
    )
      return true;
    const candidateResources = closure(candidate.resourceIds);
    return !scene.variants.some(
      (other) =>
        other.strategy === candidate.strategy &&
        (other.quality > candidate.quality ||
          (other.quality === candidate.quality && other.id < candidate.id)) &&
        canonical(other.renderer) === canonical(candidate.renderer) &&
        canonical([...other.capabilities].sort()) ===
          canonical([...candidate.capabilities].sort()) &&
        canonical([...other.requiresFeatures].sort()) ===
          canonical([...candidate.requiresFeatures].sort()) &&
        profileNoWorse(
          other.costProfileId,
          candidate.costProfileId,
          profiles,
        ) &&
        [...closure(other.resourceIds)].every((id) =>
          candidateResources.has(id),
        ),
    );
  });
}

async function publish(path: string, value: string | Uint8Array) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, value, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function compileScene(
  input: string,
  out: string,
  options: { prune?: boolean } = {},
) {
  const started = process.hrtime.bigint();
  const root = await realpath(dirname(input));
  const declaration: Declaration = JSON.parse(await readFile(input, "utf8"));
  const schema = JSON.parse(
    await readFile(new URL("./manifest.schema.json", import.meta.url), "utf8"),
  );
  const policy = JSON.parse(
    await readFile(new URL("./policy.defaults.json", import.meta.url), "utf8"),
  );
  const validate = createManifestValidator(schema);
  const validation = {
    manifestUrl: new URL("https://compiler.invalid/manifest.json"),
    maxResourceCount: Number(policy.maxResourceCount),
    stateAdapterIds: new Set(["orbit-pose-v1"]),
  };
  if (
    !Array.isArray(declaration.resources) ||
    declaration.resources.length > validation.maxResourceCount
  )
    throw new Error("Invalid resource declarations");

  const payloads = new Map<string, Uint8Array>();
  const resources: Asset[] = [];
  for (const resource of byId(declaration.resources)) {
    const ext = extname(resource.file);
    if (
      !Object.hasOwn(extensions, resource.kind) ||
      !extensions[resource.kind]?.includes(ext)
    )
      throw new Error(`Invalid file type for ${resource.id}`);
    const path = await realpath(resolve(root, resource.file));
    const local = relative(root, path);
    if (!local || isAbsolute(local) || /^\.\.(?:[\\/]|$)/.test(local))
      throw new Error(`Resource outside scene directory: ${resource.id}`);
    const data = await readFile(path);
    const sha256 = hash(data);
    const url = `assets/${sha256}${ext}`;
    resources.push({
      id: resource.id,
      kind: resource.kind,
      url,
      sha256,
      dependsOn: [...resource.dependsOn].sort(),
      estimatedGpuBytes: resource.estimatedGpuBytes,
      decodedBytes: resource.decodedBytes ?? data.length,
      compressedBytesEstimate: brotliCompressSync(data).length,
    });
    if (payloads.has(url))
      throw new Error(
        `Duplicate artifact ${resource.id}; share its existing resource ID`,
      );
    payloads.set(url, data);
  }
  const transitions = byId(declaration.transitionRules);
  const scenes = byId(declaration.scenes).map((scene) => ({
    ...scene,
    variants: byId(scene.variants),
  }));
  const base = {
    schemaVersion: "2.0",
    buildId: "pending",
    resources,
    scenes,
    costProfiles: declaration.costProfiles,
    transitionRules: transitions,
    candidateGroups: [] as { id: string; edgeIds: string[] }[],
  };
  validate(base, validation);
  const byResource = new Map(
    resources.map((resource) => [resource.id, resource]),
  );
  const closure = (roots: string[]) => {
    const visited = new Set<string>();
    const pending = [...roots];
    while (pending.length) {
      const id = pending.pop();
      if (id === undefined || visited.has(id)) continue;
      const resource = byResource.get(id);
      if (!resource) throw new Error(`Unknown resource ${id}`);
      visited.add(id);
      pending.push(...resource.dependsOn);
    }
    return visited;
  };
  const perScene = new Map(scenes.map((scene) => [scene.id, scene]));
  const closures = new Map<string, Set<string>>();
  const inverse = new Map<string, Edge[]>();
  for (const scene of scenes) {
    const fallback = scene.variants.find(
      (v) => v.id === scene.fallbackVariantId,
    );
    if (
      !fallback ||
      !["gallery", "static"].includes(fallback.strategy) ||
      ![...closure(fallback.resourceIds)].some(
        (id) => byResource.get(id)?.kind === "preview",
      )
    ) {
      throw new Error(`Scene ${scene.id} requires a static preview fallback`);
    }
    for (const variant of scene.variants) {
      const owned = closure(variant.resourceIds);
      for (const [field, kind] of [
        ["shader", "wgsl"],
        ["mesh", "geometry"],
        ["texture", "texture"],
      ] as const) {
        const id = variant.renderer[field];
        if (
          id !== undefined &&
          (typeof id !== "string" ||
            !owned.has(id) ||
            byResource.get(id)?.kind !== kind)
        ) {
          throw new Error(
            `Variant ${variant.id} has an invalid renderer ${field} reference`,
          );
        }
      }
      if (
        variant.id !== fallback.id &&
        !scene.minimumCapabilities.every((cap) =>
          variant.capabilities.includes(cap),
        )
      ) {
        throw new Error(
          `Variant ${variant.id} violates the capability floor for ${scene.id}`,
        );
      }
    }
  }
  for (const edge of transitions) {
    const scene = perScene.get(edge.sceneId);
    const to = scene?.variants.find((v) => v.id === edge.to);
    const from = scene?.variants.find((v) => v.id === edge.from);
    if (
      !scene ||
      !to ||
      !from ||
      from === to ||
      !scene.minimumCapabilities.every((cap) => to.capabilities.includes(cap))
    ) {
      throw new Error(`Incompatible transition ${edge.id}`);
    }
    const ids = closure([...to.resourceIds, ...edge.extraResourceIds]);
    closures.set(edge.id, ids);
    const resident = closure(from.resourceIds);
    for (const id of ids) {
      if (resident.has(id)) continue;
      const list = inverse.get(id) ?? [];
      list.push(edge);
      inverse.set(id, list);
    }
  }
  const cap = Number(policy.offlineGroupCap);
  const sizeCap = Number(policy.groupSizeCap);
  const priority = (e: Edge) => perScene.get(e.sceneId)?.priority ?? 0;
  const bytes = (e: Edge) =>
    [...(closures.get(e.id) ?? [])].reduce(
      (n, id) => n + (byResource.get(id)?.compressedBytesEstimate ?? 0),
      0,
    );
  const candidates = new Map<string, string[]>();
  function add(edges: Edge[]) {
    const ids = edges.map((e) => e.id).sort();
    const key = canonical(ids);
    if (candidates.has(key)) return true;
    if (candidates.size >= cap) return false;
    candidates.set(key, ids);
    return true;
  }
  let truncated = false;
  for (const edge of [...transitions].sort(
    (a, b) => priority(b) - priority(a) || bytes(a) - bytes(b),
  )) {
    if (!add([edge])) {
      truncated = true;
      break;
    }
  }
  // Enumerate compatible pairs and clusters under a separate bounded offline visit budget.
  let visits = 0;
  const visitCap = cap * sizeCap * 16;
  function collect(
    ranked: Edge[],
    size: number,
    start: number,
    group: Edge[],
    seen: Set<string>,
  ) {
    if (group.length === size) return add(group);
    for (
      let index = start;
      index <= ranked.length - (size - group.length);
      index++
    ) {
      if (++visits > visitCap) return false;
      const edge = ranked[index];
      if (!edge || seen.has(edge.sceneId)) continue;
      if (
        !collect(
          ranked,
          size,
          index + 1,
          [...group, edge],
          new Set([...seen, edge.sceneId]),
        )
      )
        return false;
    }
    return true;
  }
  for (let size = 2; size <= sizeCap && !truncated; size++) {
    for (const bucket of inverse.values()) {
      if (new Set(bucket.map((edge) => edge.sceneId)).size < size) continue;
      const ranked = [...bucket].sort(
        size % 2 === 0
          ? (a, b) => priority(b) - priority(a) || bytes(a) - bytes(b)
          : (a, b) => bytes(a) - bytes(b) || priority(b) - priority(a),
      );
      if (!collect(ranked, size, 0, [], new Set())) {
        truncated = true;
        break;
      }
    }
  }
  const pruned = scenes.map((scene) => ({
    ...scene,
    variants:
      options.prune === false
        ? scene.variants
        : prune(
            scene,
            transitions.filter((edge) => edge.sceneId === scene.id),
            declaration.costProfiles,
            closure,
          ),
  }));
  const body = {
    ...base,
    scenes: pruned,
    candidateGroups: byId(
      [...candidates.values()].map((edgeIds) => ({
        id: `group-${hash(canonical(edgeIds)).slice(0, 24)}`,
        edgeIds,
      })),
    ),
  };
  const manifest = { ...body, buildId: hash(canonical(body)) };
  validate(manifest, validation);
  const json = canonical(manifest);
  await mkdir(resolve(out, "assets"), { recursive: true });
  for (const [url, bytes] of payloads) await publish(resolve(out, url), bytes);
  const graph = {
    buildId: manifest.buildId,
    variantClosures: Object.fromEntries(
      pruned.map((scene) => [
        scene.id,
        Object.fromEntries(
          scene.variants.map((variant) => [
            variant.id,
            [...closure(variant.resourceIds)].sort(),
          ]),
        ),
      ]),
    ),
    closures: Object.fromEntries(
      [...closures].map(([id, set]) => [id, [...set].sort()]),
    ),
    sharedIndex: Object.fromEntries(
      [...inverse]
        .filter(([, edges]) => new Set(edges.map((e) => e.sceneId)).size > 1)
        .map(([id, edges]) => [id, edges.map((e) => e.id)]),
    ),
    droppedVariants: Object.fromEntries(
      scenes.map((scene, i) => [
        scene.id,
        scene.variants
          .filter((v) => !pruned[i]?.variants.includes(v))
          .map((v) => v.id),
      ]),
    ),
    truncated,
    manifestBytes: Buffer.byteLength(json),
    groupCap: cap,
    groupSizeCap: sizeCap,
    visitCap,
    visits,
    toolchain: { node: process.version, brotli: process.versions.brotli },
  };
  await publish(resolve(out, "graph.json"), canonical(graph));
  await publish(resolve(out, "manifest.json"), json);
  return {
    manifest,
    graph,
    elapsedMs: Number(process.hrtime.bigint() - started) / 1e6,
  };
}
