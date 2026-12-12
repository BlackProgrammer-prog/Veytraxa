import { setupWasmOrbit } from "./wasm-orbit.mjs";
import { OrthographicCamera, Scene, WebGLRenderer } from "three";
import { createThreeAdapter } from "veytraxa/three";
const renderer = new WebGLRenderer({ canvas: document.querySelector("canvas") });
renderer.setSize(320, 240);
const scene = new Scene();
const camera = new OrthographicCamera(-1.3, 1.3, 1, -1, 0.1, 10);
camera.position.z = 3;
const adapter = createThreeAdapter({ parent: scene });
const cloud = await adapter.load("/veytraxa/cloud/data.json", { initialChunks: 1 });
const status = document.querySelector("#status");
function render() { renderer.render(scene, camera); status.textContent = `Points: ${cloud.loadedPoints}`; }
render();
document.querySelector("#extend").onclick = async () => { await cloud.loadAll(); render(); };
document.querySelector("#move").onclick = () => { cloud.updatePosition(0, 0.15, 0, 0); render(); status.textContent = "Updated"; };
setupWasmOrbit(camera, render);
globalThis.host = { renderer, scene, camera, adapter, cloud };
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  adapter.dispose();
  renderer.dispose();
});
