import { AnimationMixer, LoadingManager } from "three";
import type {
  AnimationClip,
  Group,
  Material,
  Mesh,
  Object3D,
  Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export interface GltfOptions {
  readonly parent: Object3D;
  /** Exact relative URI to preloaded file. Embedded data URLs need no entry. */
  readonly assets?: ReadonlyMap<string, Blob>;
  readonly signal?: AbortSignal;
}

export interface GltfScene {
  readonly scene: Group;
  readonly clips: readonly AnimationClip[];
  readonly mixer: AnimationMixer;
  dispose(): void;
}

const maxInput = 64 * 1024 * 1024;
const maxBytes = 256 * 1024 * 1024;
const embedded =
  /^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp))(?:;base64)?,/i;

function gltfJson(input: string | ArrayBuffer) {
  if (typeof input === "string")
    return JSON.parse(input) as Record<string, unknown>;
  const view = new DataView(input);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (view.byteLength < 4 || view.getUint32(0, true) !== 0x46546c67) {
    return JSON.parse(decoder.decode(input)) as Record<string, unknown>;
  }
  if (
    view.byteLength < 20 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== view.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  ) {
    throw new TypeError("Invalid GLB header");
  }
  const length = view.getUint32(12, true);
  if (length > view.byteLength - 20)
    throw new RangeError("Invalid GLB JSON length");
  return JSON.parse(
    decoder.decode(new Uint8Array(input, 20, length)),
  ) as Record<string, unknown>;
}

function assetName(uri: string) {
  return (
    /^[a-z0-9_@ -][a-z0-9_@ ./%-]*$/i.test(uri) &&
    uri
      .split("/")
      .every((part) => part !== "." && part !== ".." && part.length > 0) &&
    !/%2e|%2f|%5c/i.test(uri)
  );
}

function disposeScenes(scenes: readonly Group[]) {
  const materials = new Set<Material>();
  const geometries = new Set<Mesh["geometry"]>();
  const textures = new Set<Texture>();
  const images = new Set<ImageBitmap>();
  const skeletons = new Set<{ dispose(): void }>();
  for (const scene of scenes) {
    scene.removeFromParent();
    scene.traverse((object) => {
      const mesh = object as Partial<Mesh> & { skeleton?: { dispose(): void } };
      if (mesh.geometry) geometries.add(mesh.geometry);
      if (mesh.skeleton) skeletons.add(mesh.skeleton);
      for (const material of Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material]) {
        if (material) materials.add(material);
      }
    });
  }
  for (const material of materials) {
    for (const value of Object.values(material) as unknown[]) {
      if (
        typeof value !== "object" ||
        value === null ||
        !("isTexture" in value) ||
        !value.isTexture
      )
        continue;
      const texture = value as Texture;
      textures.add(texture);
      if (
        typeof ImageBitmap !== "undefined" &&
        texture.image instanceof ImageBitmap
      )
        images.add(texture.image);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
  for (const image of images) image.close();
}

/** Parse caller-provided glTF 2.0 bytes. The parent and renderer remain host-owned. */
export async function mountGltf(
  input: string | ArrayBuffer,
  options: GltfOptions,
): Promise<GltfScene> {
  const { signal, parent } = options;
  signal?.throwIfAborted();
  const length =
    typeof input === "string" ? new Blob([input]).size : input.byteLength;
  if (length === 0 || length > maxInput)
    throw new RangeError("glTF input exceeds the supported size");
  const json = gltfJson(input);
  const asset = json?.asset as { version?: unknown } | undefined;
  if (
    asset?.version !== "2.0" ||
    !Array.isArray(json.scenes) ||
    json.scenes.length === 0 ||
    (json.scene !== undefined &&
      (typeof json.scene !== "number" ||
        !Number.isSafeInteger(json.scene) ||
        json.scene < 0 ||
        json.scene >= json.scenes.length))
  ) {
    throw new TypeError("Expected a glTF 2.0 asset containing a scene");
  }
  const supported = new Set([
    "KHR_materials_unlit",
    "KHR_texture_transform",
    "KHR_mesh_quantization",
  ]);
  if (
    json.extensionsRequired !== undefined &&
    (!Array.isArray(json.extensionsRequired) ||
      !json.extensionsRequired.every(
        (name: unknown) => typeof name === "string" && supported.has(name),
      ))
  ) {
    throw new TypeError("Unsupported required glTF extension");
  }
  for (const list of [json.buffers, json.images]) {
    if (!Array.isArray(list)) continue;
    for (const item of list as Array<{ uri?: unknown }>) {
      const uri = item?.uri;
      if (
        uri !== undefined &&
        (typeof uri !== "string" ||
          !(embedded.test(uri) || (assetName(uri) && options.assets?.has(uri))))
      ) {
        throw new TypeError(
          "glTF external assets must be supplied by the caller",
        );
      }
    }
  }
  const urls = new Map<string, string>();
  let total = length;
  const manager = new LoadingManager();
  manager.setURLModifier((uri) => {
    if (embedded.test(uri) || uri.startsWith("blob:")) return uri;
    const asset = options.assets?.get(uri);
    if (!asset || !assetName(uri)) {
      throw new Error(`glTF asset must be supplied by the caller: ${uri}`);
    }
    const cached = urls.get(uri);
    if (cached) return cached;
    total += asset.size;
    if (total > maxBytes)
      throw new RangeError("glTF assets exceed the supported size");
    const objectUrl = URL.createObjectURL(asset);
    urls.set(uri, objectUrl);
    return objectUrl;
  });

  try {
    const result = await new GLTFLoader(manager).parseAsync(input, "");
    if (signal?.aborted) {
      disposeScenes(result.scenes);
      signal.throwIfAborted();
    }
    const { scene, animations: clips } = result;
    const mixer = new AnimationMixer(scene);
    let disposed = false;
    function dispose() {
      if (disposed) return;
      disposed = true;
      signal?.removeEventListener("abort", dispose);
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      disposeScenes(result.scenes);
    }
    signal?.addEventListener("abort", dispose, { once: true });
    try {
      parent.add(scene);
      signal?.throwIfAborted();
      return { scene, clips, mixer, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  } finally {
    for (const url of urls.values()) URL.revokeObjectURL(url);
  }
}
