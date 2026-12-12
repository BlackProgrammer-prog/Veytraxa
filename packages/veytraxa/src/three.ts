import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Points,
  PointsMaterial,
} from "three";
import type { Material, Object3D } from "three";
import { fetchExecutionAsset } from "./execution/assets.js";
import { pointsPerChunk, pointStride } from "./execution/data-model.js";
import type { DataPlan } from "./execution/data-model.js";
import { compiledManifestUrl, readDataPlan } from "./sdk/resources.js";

export interface ThreeOptions {
  readonly parent: Object3D;
  readonly material?: Material;
  readonly baseUrl?: string | URL;
  readonly fetch?: typeof fetch;
}
export interface ThreeLoadOptions {
  readonly initialChunks?: number;
  readonly signal?: AbortSignal;
}
export interface ThreePointHandle {
  readonly object: Points<BufferGeometry, Material>;
  readonly plan: DataPlan;
  readonly loadedPoints: number;
  loadAll(): Promise<void>;
  updatePosition(index: number, x: number, y: number, z: number): void;
  dispose(): void;
}

export function createThreeAdapter(options: ThreeOptions) {
  const lifetime = new AbortController();
  const request = options.fetch ?? globalThis.fetch;
  const handles = new Set<ThreePointHandle>();
  return {
    async load(
      input: string | URL,
      config: ThreeLoadOptions = {},
    ): Promise<ThreePointHandle> {
      const base = options.baseUrl ?? globalThis.document?.baseURI;
      if (!base)
        throw new TypeError(
          "Three adapter requires a base URL outside a browser",
        );
      const url = compiledManifestUrl(input, base);
      const controller = new AbortController();
      const signal = AbortSignal.any([
        lifetime.signal,
        controller.signal,
        ...(config.signal ? [config.signal] : []),
      ]);
      const transfer = () =>
        AbortSignal.any([signal, AbortSignal.timeout(20000)]);
      signal.throwIfAborted();
      const plan = await readDataPlan(url, request, transfer());
      const prefix = config.initialChunks ?? plan.chunks.length;
      if (
        !Number.isSafeInteger(prefix) ||
        prefix < 1 ||
        prefix > plan.chunks.length
      ) {
        throw new RangeError("Invalid initial data chunk count");
      }

      const geometry = new BufferGeometry();
      const attribute = new BufferAttribute(
        new Float32Array(plan.pointCount * 3),
        3,
      );
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute("position", attribute);
      geometry.setDrawRange(0, 0);
      const material =
        options.material ??
        new PointsMaterial({ color: 0x51c4ff, size: 0.045 });
      const object = new Points(geometry, material);
      // The prefix and subsequent edits change the bounds. Keep this cloud visible.
      object.frustumCulled = false;
      function markUpdated(start: number, count: number) {
        const previous = attribute.updateRanges[0];
        const from = Math.min(start, previous?.start ?? start);
        const end = Math.max(
          start + count,
          (previous?.start ?? 0) + (previous?.count ?? 0),
        );
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(from, end - from);
        attribute.needsUpdate = true;
      }
      let loadedPoints = 0;
      let loadedChunks = 0;
      let pending: Promise<void> = Promise.resolve();
      function loadThrough(end: number) {
        const operation = pending.then(async () => {
          signal.throwIfAborted();
          while (loadedChunks < end) {
            const chunk = plan.chunks[loadedChunks];
            if (!chunk) throw new RangeError("Data chunk is out of bounds");
            const bytes = await fetchExecutionAsset(
              chunk,
              "data-points",
              url,
              pointsPerChunk * pointStride,
              request,
              transfer(),
            );
            signal.throwIfAborted();
            const decoded = new DataView(
              bytes.buffer,
              bytes.byteOffset,
              bytes.byteLength,
            );
            for (let i = 0; i < chunk.count; i++) {
              for (let axis = 0; axis < 3; axis++) {
                const value = decoded.getFloat32(
                  i * pointStride + axis * 4,
                  true,
                );
                const low = chunk.bounds[axis * 2];
                const high = chunk.bounds[axis * 2 + 1];
                if (
                  !Number.isFinite(value) ||
                  low === undefined ||
                  high === undefined ||
                  value < low ||
                  value > high
                )
                  throw new Error("Point exceeds compiled chunk bounds");
                attribute.array[(chunk.start + i) * 3 + axis] = value;
              }
            }
            markUpdated(chunk.start * 3, chunk.count * 3);
            loadedPoints += chunk.count;
            loadedChunks++;
            geometry.setDrawRange(0, loadedPoints);
          }
        });
        pending = operation.catch(() => undefined);
        return operation;
      }

      let disposed = false;
      const handle: ThreePointHandle = {
        object,
        plan,
        get loadedPoints() {
          return loadedPoints;
        },
        loadAll: () => loadThrough(plan.chunks.length),
        updatePosition(index, x, y, z) {
          signal.throwIfAborted();
          if (
            !Number.isInteger(index) ||
            index < 0 ||
            index >= loadedPoints ||
            [x, y, z].some(
              (value) => !Number.isFinite(value) || Math.abs(value) > 2,
            )
          ) {
            throw new RangeError("Invalid Three.js point update");
          }
          attribute.setXYZ(index, x, y, z);
          markUpdated(index * 3, 3);
          geometry.boundingSphere = null;
          geometry.boundingBox = null;
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          controller.abort();
          config.signal?.removeEventListener("abort", handle.dispose);
          handles.delete(handle);
          object.removeFromParent();
          geometry.dispose();
          if (!options.material) material.dispose();
        },
      };
      handles.add(handle);
      config.signal?.addEventListener("abort", handle.dispose, { once: true });
      try {
        await loadThrough(prefix);
        signal.throwIfAborted();
        options.parent.add(object);
        return handle;
      } catch (error) {
        handle.dispose();
        throw error;
      }
    },
    dispose() {
      lifetime.abort();
      for (const handle of handles) handle.dispose();
    },
  };
}
