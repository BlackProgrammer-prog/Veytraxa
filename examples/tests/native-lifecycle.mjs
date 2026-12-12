import { createEngine } from "veytraxa";
const canvas = document.querySelector("canvas");
const manifest = "/veytraxa/cloud/data.json";
const status = document.querySelector("#status");
function check(value, context) { if (!value) throw new Error(context); }
async function rejects(job, predicate, context) {
  try {
    await job;
  } catch (error) {
    check(predicate(error), context + ": " + error);
    return;
  }
  throw new Error(context + ": no rejection");
}

try {
  let device;
  let input;
  const adapter = await navigator.gpu.requestAdapter();
  const delegated = {
    requestAdapter: async () => ({ requestDevice: async () => device = await adapter.requestDevice() }),
    getPreferredCanvasFormat: () => navigator.gpu.getPreferredCanvasFormat(),
  };
  const lost = new Promise((resolve) => { input = resolve; });
  const engine = createEngine({ canvas, gpu: delegated, onDeviceLost: input });
  await rejects(engine.load(manifest, { maxGpuBytes: 16 }),
    (error) => error.code === "load", "Budget failure");
  const first = await engine.load(manifest, { initialChunks: 1 });
  first.render();
  await rejects(engine.load("/missing.json"), (error) => error.code === "load", "Failed scene replacement");
  first.render();
  const controller = new AbortController();
  const second = await engine.load(manifest, { signal: controller.signal, initialChunks: 1 });
  await rejects(Promise.resolve().then(() => first.render()), (e) => e.name === "AbortError", "Old scene lifetime");
  second.render();
  controller.abort();
  await rejects(second.loadAll(), (e) => e.name === "AbortError", "Active resources cancel on signal");
  const next = new AbortController();
  const hold = createEngine({ canvas: document.createElement("canvas"), fetch: async (_url, init) => {
    await new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
  } });
  const pending = hold.load(manifest, { signal: next.signal });
  next.abort();
  await rejects(pending, (e) => e.name === "AbortError", "In-flight cancellation");
  hold.dispose();
  const final = await engine.load(manifest, { initialChunks: 1 });
  final.render();
  device.destroy();
  check((await lost).code === "device-lost", "Device loss event");
  await rejects(engine.load(manifest), (e) => e.code === "closed", "Engine closes on loss");
  const fallback = createEngine({ canvas, gpu: { requestAdapter: async () => null } });
  await rejects(fallback.load(manifest), (e) => e.code === "unsupported", "Missing adapter");
  fallback.dispose();
  status.textContent = "Lifecycle passed";
} catch (error) {
  status.textContent = String(error);
  throw error;
}
