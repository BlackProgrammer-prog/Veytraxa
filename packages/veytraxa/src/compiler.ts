import Ajv2020 from "ajv/dist/2020.js";
import type { SchemaObject } from "ajv";

type ManifestVariant = {
  id: string;
  resourceIds: string[];
  costProfileId: string | null;
};

interface ManifestGraph {
  resources: { id: string; url: string; dependsOn: string[] }[];
  scenes: {
    id: string;
    fallbackVariantId: string;
    variants: ManifestVariant[];
  }[];
  costProfiles: Record<string, unknown>;
  transitionRules: {
    id: string;
    sceneId: string;
    from: string;
    to: string;
    extraResourceIds: string[];
    stateAdapterId: string;
    transitionCostProfileId: string | null;
  }[];
  candidateGroups: { id: string; edgeIds: string[] }[];
}

export interface ManifestValidationOptions {
  readonly manifestUrl: URL;
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly stateAdapterIds: ReadonlySet<string>;
  readonly maxResourceCount: number;
}

function indexById<T extends { id: string }>(
  items: readonly T[],
  kind: string,
): Map<string, T> {
  const index = new Map<string, T>();
  for (const item of items) {
    if (index.has(item.id)) throw new Error(`Duplicate ${kind}: ${item.id}`);
    index.set(item.id, item);
  }
  return index;
}

function resolveId<T>(
  index: ReadonlyMap<string, T>,
  id: string,
  context: string,
): T {
  const entry = index.get(id);
  if (entry === undefined)
    throw new Error(`${context} references unknown ID: ${id}`);
  return entry;
}

function checkResourceUrl(
  value: string,
  options: ManifestValidationOptions,
): void {
  const rawPath = value.split(/[?#]/, 1)[0] ?? "";
  const safePath = rawPath.split("/").every((segment) => {
    const decoded = decodeURIComponent(segment);
    return decoded !== ".." && !/[\\/]/.test(decoded);
  });
  const url = new URL(value, options.manifestUrl);
  const localHttp =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const allowedOrigin =
    url.origin === options.manifestUrl.origin ||
    options.allowedOrigins?.has(url.origin);
  if (
    !safePath ||
    !(url.protocol === "https:" || localHttp) ||
    !allowedOrigin ||
    url.username ||
    url.password ||
    url.hash ||
    /\s/.test(value)
  ) {
    throw new Error(`Untrusted resource URL: ${value}`);
  }
}

/** Compile the supplied v2 schema once on the offline tool side. */
export function createManifestValidator(schema: SchemaObject) {
  const ajv = new Ajv2020.Ajv2020({ allErrors: true });
  const validate = ajv.compile<ManifestGraph>(schema);

  return (value: unknown, options: ManifestValidationOptions): void => {
    if (!validate(value)) throw new Error(ajv.errorsText(validate.errors));
    if (
      !Number.isSafeInteger(options.maxResourceCount) ||
      options.maxResourceCount < 1
    ) {
      throw new Error("Invalid manifest resource cap");
    }
    if (value.resources.length > options.maxResourceCount) {
      throw new Error("Manifest resource count exceeds the configured cap");
    }

    const resources = indexById(value.resources, "resource");
    const dependents = new Map<string, string[]>();
    const indegrees = new Map<string, number>();
    const ready: string[] = [];
    for (const resource of resources.values()) {
      checkResourceUrl(resource.url, options);
      indegrees.set(resource.id, resource.dependsOn.length);
      if (resource.dependsOn.length === 0) ready.push(resource.id);
      for (const dependency of resource.dependsOn) {
        resolveId(resources, dependency, resource.id);
        const waiting = dependents.get(dependency) ?? [];
        waiting.push(resource.id);
        dependents.set(dependency, waiting);
      }
    }
    for (const id of ready) {
      for (const dependent of dependents.get(id) ?? []) {
        const remaining = (indegrees.get(dependent) ?? 0) - 1;
        indegrees.set(dependent, remaining);
        if (remaining === 0) ready.push(dependent);
      }
    }
    if (ready.length !== resources.size)
      throw new Error("Resource dependency cycle");

    const profiles = new Map(Object.entries(value.costProfiles));
    const variantsByScene = new Map<string, Map<string, ManifestVariant>>();
    for (const scene of indexById(value.scenes, "scene").values()) {
      const variants = indexById(scene.variants, "variant");
      variantsByScene.set(scene.id, variants);
      resolveId(variants, scene.fallbackVariantId, scene.id);
      for (const variant of variants.values()) {
        for (const id of variant.resourceIds)
          resolveId(resources, id, variant.id);
        if (variant.costProfileId !== null)
          resolveId(profiles, variant.costProfileId, variant.id);
      }
    }

    const edges = indexById(value.transitionRules, "transition edge");
    for (const edge of edges.values()) {
      const variants = resolveId(variantsByScene, edge.sceneId, edge.id);
      resolveId(variants, edge.from, edge.id);
      resolveId(variants, edge.to, edge.id);
      for (const id of edge.extraResourceIds) resolveId(resources, id, edge.id);
      if (edge.transitionCostProfileId !== null)
        resolveId(profiles, edge.transitionCostProfileId, edge.id);
      if (!options.stateAdapterIds.has(edge.stateAdapterId)) {
        throw new Error(
          `${edge.id} references unsupported state adapter: ${edge.stateAdapterId}`,
        );
      }
    }

    for (const group of indexById(
      value.candidateGroups,
      "candidate group",
    ).values()) {
      const scenes = new Set<string>();
      for (const id of group.edgeIds) {
        const { sceneId } = resolveId(edges, id, group.id);
        if (scenes.has(sceneId))
          throw new Error(`${group.id} repeats scene: ${sceneId}`);
        scenes.add(sceneId);
      }
    }
  };
}

export { compileScene } from "./offline.js";
