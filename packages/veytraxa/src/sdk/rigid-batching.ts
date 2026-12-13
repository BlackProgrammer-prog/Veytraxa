import { Matrix4, Mesh } from "three";
import type { Material, Object3D } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

function signature(mesh: Mesh) {
  const { geometry } = mesh;
  const attributes = Object.keys(geometry.attributes).sort().map(name => {
    const attr = geometry.getAttribute(name);
    return [name, attr.itemSize, attr.normalized, attr.array.constructor.name, "isInterleavedBufferAttribute" in attr];
  });
  return JSON.stringify([geometry.index !== null, attributes,
    mesh.castShadow, mesh.receiveShadow, mesh.layers.mask]);
}

/** Batch a static model that moves as a single rigid object. Dispose before disposing the source model. */
export function batchRigidModel(root: Object3D) {
  root.updateWorldMatrix(true, true);
  const inverse = root.matrixWorld.clone().invert();
  const local = new Matrix4();
  const grouped = new Map<Material, Map<string, Mesh[]>>();
  root.traverseVisible(object => {
    if (!(object instanceof Mesh) || object === root || object.children.length ||
        "isSkinnedMesh" in object || "isInstancedMesh" in object || object.morphTargetInfluences ||
        object.renderOrder !== 0 || !object.frustumCulled || Array.isArray(object.material) ||
        object.material.transparent || ("transmission" in object.material && Number(object.material.transmission) > 0) ||
        object.geometry.drawRange.start !== 0 || object.geometry.drawRange.count !== Infinity ||
        Object.keys(object.geometry.morphAttributes).length || object.matrixWorld.determinant() <= 0) return;
    let styles = grouped.get(object.material);
    if (!styles) {
      styles = new Map();
      grouped.set(object.material, styles);
    }
    const key = signature(object);
    const group = styles.get(key);
    if (group) group.push(object);
    else styles.set(key, [object]);
  });

  const batches: Mesh[] = [];
  const originals: Mesh[] = [];
  function dispose() {
    for (const mesh of batches.splice(0)) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    for (const mesh of originals.splice(0)) mesh.visible = true;
  }
  try {
    for (const [material, styles] of grouped) {
      for (const group of styles.values()) {
        const first = group[0];
        if (!first || group.length < 2) continue;
        const geometries = group.map(mesh => {
          local.multiplyMatrices(inverse, mesh.matrixWorld);
          return mesh.geometry.clone().applyMatrix4(local);
        });
        let merged;
        try {
          merged = mergeGeometries(geometries);
        } finally {
          for (const geometry of geometries) geometry.dispose();
        }
        if (!merged) continue;
        merged.computeBoundingSphere();
        const batch = new Mesh(merged, material);
        batch.castShadow = first.castShadow;
        batch.receiveShadow = first.receiveShadow;
        batch.layers.mask = first.layers.mask;
        batches.push(batch);
        root.add(batch);
        for (const mesh of group) {
          originals.push(mesh);
          mesh.visible = false;
        }
      }
    }
    return { batches: batches.length, meshesReplaced: originals.length, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
