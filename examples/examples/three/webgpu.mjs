import { OrthographicCamera, Scene, WebGPURenderer } from "three/webgpu";
import { createThreeAdapter } from "veytraxa/three";

const status = document.querySelector("#status");
const renderer = new WebGPURenderer({ canvas: document.querySelector("canvas") });
const scene = new Scene();
const camera = new OrthographicCamera(-1.3, 1.3, 1, -1, 0.1, 10);
camera.position.z = 3;
let active = true;
const adapter = createThreeAdapter({ parent: scene });
function dispose() {
  active = false;
  adapter.dispose();
  renderer.dispose();
}
try {
  await renderer.init();
  if (active) {
    renderer.setSize(320, 240);
    const cloud = await adapter.load("/veytraxa/cloud/data.json", { initialChunks: 1 });
    renderer.render(scene, camera);
    status.textContent = `Points: ${cloud.loadedPoints}`;
    // Diagnostic only. The adapter itself never accesses the renderer or backend.
    status.dataset.backend = renderer.backend.isWebGPUBackend ? "webgpu" : "fallback";
  }
} catch (error) {
  dispose();
  status.textContent = String(error);
}
window.addEventListener("pagehide", (event) => { if (!event.persisted) dispose(); });
