import { loadOrbitTransform, loadBakedOrbitTransform } from "veytraxa/animation/wasm";

export function setupWasmOrbit(camera, render) {
  const matrix = new Float32Array(16);
  const control = document.querySelector("#wasm-orbit");
  const baked = document.querySelector("#wasm-baked");
  const status = document.querySelector("#wasm-status");
  const lifetime = new AbortController();
  const load = (loader, name) =>
    loader(new URL("./wasm/" + name + ".wasm", location.href), location.origin, lifetime.signal);
  let liveKernel;
  let bakedKernel;
  function show() {
    camera.position.set(matrix[8] * 3, matrix[9] * 3, matrix[10] * 3);
    camera.lookAt(0, 0, 0);
    render();
  }
  function bind(button, action) {
    button.onclick = async () => {
      button.disabled = true;
      try { await action(); } catch (error) {
        if (!lifetime.signal.aborted) status.textContent = String(error);
      } finally { button.disabled = false; }
    };
  }
  bind(control, async () => {
    liveKernel ??= await load(loadOrbitTransform, "animation_base");
    liveKernel(0, 0.55, 0.15, matrix);
    show();
    status.textContent = "Rust orbit applied";
  });
  bind(baked, async () => {
    bakedKernel ??= await load(loadBakedOrbitTransform, "animation_extra");
    bakedKernel([0, 1], [1, 0], 0.5, 0, 0.15, matrix);
    show();
    status.textContent = "Rust baked orbit applied";
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) lifetime.abort();
  });
}
