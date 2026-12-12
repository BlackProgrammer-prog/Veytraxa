import { createEngine } from "veytraxa";
const canvas = document.querySelector("#scene");
const engine = createEngine({ canvas, onDeviceLost: (error) => { canvas.hidden = true; report(error.message); } });
const report = (text) => { document.querySelector("#status").textContent = text; };
try {
  const scene = await engine.load("/veytraxa/cloud/data.json", { initialChunks: 1 });
  scene.render();
  canvas.hidden = false;
  report("Ready");
  globalThis.viewer = scene;
  document.querySelector("#extend").onclick = async () => {
    await scene.loadAll();
    scene.render();
    report(`Loaded ${scene.stats().pointsLoaded}`);
  };
  document.querySelector("#move").onclick = () => {
    scene.updatePoint(0, [0.15, 0, 0, 10, 0]);
    scene.render();
    report("Updated");
  };
  canvas.onclick = (event) => {
    const bounds = canvas.getBoundingClientRect();
    const index = scene.pick(
      (event.clientX - bounds.left) * canvas.width / bounds.width,
      (event.clientY - bounds.top) * canvas.height / bounds.height,
    );
    report(index === undefined ? "No point" : scene.point(index)[5]);
  };
} catch (error) {
  engine.dispose();
  report(error.message);
}
window.addEventListener("pagehide", (event) => { if (!event.persisted) engine.dispose(); });
