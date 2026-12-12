import * as THREE from "three";

const mode = new URLSearchParams(location.search).get("mode") ?? "companion";
const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector("canvas") });
renderer.setSize(320, 240);
const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1.3, 1.3, 1, -1, 0.1, 10);
camera.position.z = 3;
const material = new THREE.PointsMaterial({ color: 0x51c4ff, size: 0.045 });
let updatePosition;
let count = 0;
const dispose = [() => renderer.dispose(), () => material.dispose()];
const engineStart = performance.now();

if (mode === "companion") {
  const { createThreeAdapter } = await import("veytraxa/three");
  const adapter = createThreeAdapter({ parent: scene, material });
  dispose.push(adapter.dispose);
  const cloud = await adapter.load("/veytraxa/cloud/data.json");
  count = cloud.loadedPoints;
  updatePosition = (index, x, y, z) => cloud.updatePosition(index, x, y, z);
} else {
  let positions;
  if (mode === "standard") {
    const source = await fetch("/cloud-source.json").then((response) => response.json());
    positions = Float32Array.from(source.points.flatMap((p) => p.slice(0, 3)));
  } else if (mode === "optimized") {
    const raw = await fetch("/cloud-positions.bin").then((response) => response.arrayBuffer());
    positions = new Float32Array(raw);
  } else {
    throw new Error("Unknown comparison path");
  }
  count = positions.length / 3;
  const geometry = new THREE.BufferGeometry();
  const attribute = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", attribute);
  const object = new THREE.Points(geometry, material);
  object.frustumCulled = false;
  scene.add(object);
  dispose.push(() => { object.removeFromParent(); geometry.dispose(); });
  updatePosition = (index, x, y, z) => {
    attribute.setXYZ(index, x, y, z);
    attribute.addUpdateRange(index * 3, 3);
    attribute.needsUpdate = true;
  };
}

function draw() { renderer.render(scene, camera); }
function update() {
  const start = performance.now();
  updatePosition(0, 0.15, 0, 0);
  draw();
  return performance.now() - start;
}
draw();
globalThis.compare = {
  mode, count, engineSetupSubmitMs: performance.now() - engineStart, update,
  draw, calls: renderer.info.render.calls,
  readPixelHash() {
    draw();
    const gl = renderer.getContext();
    const pixels = new Uint8Array(320 * 240 * 4);
    gl.readPixels(0, 0, 320, 240, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return crypto.subtle.digest("SHA-256", pixels).then((hash) =>
      Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""));
  },
};
document.querySelector("#status").textContent = "Ready";
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) while (dispose.length) dispose.pop()();
});
