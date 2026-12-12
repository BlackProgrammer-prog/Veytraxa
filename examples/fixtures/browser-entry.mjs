import { createEngine } from "veytraxa";
import { mountGltf } from "veytraxa/three/gltf";
import { Scene, OrthographicCamera, WebGLRenderer } from "three";
import { assetFixture, asGlb } from "./animation-fixture.mjs";

const check = (v, message) => { if (!v) throw new Error(message); };
const close = (x,y) => Math.abs(x-y) < 1e-4;
const report = {};
const parent = new Scene();
const controller = new AbortController();
const {gltf,bytes} = assetFixture();
const model = await mountGltf(asGlb(gltf,bytes),{parent,signal:controller.signal});
const mesh = model.scene.getObjectByName("mesh");
const bone = model.scene.getObjectByName("bone");
const mixer = model.mixer;
mixer.clipAction(model.clips[0]).play();
mixer.update(.5);
check(mesh.isSkinnedMesh && close(bone.quaternion.z, Math.sin(Math.PI/8)), "Skeletal interpolation");
check(close(mesh.morphTargetInfluences[0],.5), "Morph interpolation");

try {
  const renderer = new WebGLRenderer({canvas: document.querySelector("#three")});
  renderer.setSize(120,120);
  const camera = new OrthographicCamera(-2,2,2,-2,.1,10);
  camera.position.z = 3;
  renderer.render(parent,camera);
  check(renderer.info.render.calls > 0, "WebGL draw");
  report.modelDraw = true;
  renderer.dispose();
} catch (error) {
  if (new URLSearchParams(location.search).has("requireDraw")) throw error;
  report.modelDraw = String(error);
}
let geometryDisposed = 0;
mesh.geometry.addEventListener("dispose",()=>geometryDisposed++);
controller.abort();
model.dispose();
check(geometryDisposed === 1 && parent.children.length === 0, "Exactly-once geometry cleanup");

gltf.buffers[0].uri = "fixture.bin";
const json = await mountGltf(JSON.stringify(gltf),{parent,assets:new Map([["fixture.bin",new Blob([bytes])]])});
json.dispose();
gltf.buffers[0].uri = "blob:https://example.invalid/bogus";
await mountGltf(JSON.stringify(gltf),{parent}).then(() => { throw new Error("Remote blob accepted"); }, (error) => {
  check(error instanceof TypeError, "URI gate");
});
report.asset = "GLB skin and morph, mapped glTF, resource ownership, forbidden URI";

const canvas = document.querySelector("#native");
const manifest = "/veytraxa/cloud/data.json";
if (new URLSearchParams(location.search).has("shared")) {
  const adapter = await navigator.gpu?.requestAdapter();
  check(adapter, "WebGPU adapter unavailable");
  report.adapter = {vendor:adapter.info.vendor, architecture:adapter.info.architecture, fallback:adapter.info.isFallbackAdapter};
  const device = await adapter.requestDevice();
  const {WebGPURenderer} = await import("three/webgpu");
  device.pushErrorScope("validation");
  const engine = createEngine({canvas,device});
  const nativeScene = await engine.load(manifest);
  nativeScene.render();
  const renderer = new WebGPURenderer({canvas:document.querySelector("#webgpu"),device});
  await renderer.init();
  check(renderer.backend.isWebGPUBackend, "Three WebGPU backend");
  const model = await mountGltf(asGlb(assetFixture().gltf, bytes), {parent});
  const camera = new OrthographicCamera(-2,2,2,-2,.1,10);
  camera.position.z = 3;
  renderer.render(parent,camera);
  await device.queue.onSubmittedWorkDone();
  check(!(await device.popErrorScope()), "Shared device draw validation");
  engine.dispose();
  renderer.render(parent,camera);
  device.pushErrorScope("validation");
  const survivor = device.createBuffer({size:4,usage: GPUBufferUsage.COPY_DST});
  device.queue.writeBuffer(survivor,0,new Uint32Array([1]));
  await device.queue.onSubmittedWorkDone();
  check(!(await device.popErrorScope()), "Borrower destroyed host device");
  survivor.destroy();
  model.dispose();
  renderer.dispose();
  device.destroy();
  report.shared = true;
} else {
  const engine = createEngine({canvas,gpu:{requestAdapter:async()=>null}});
  try {
    await engine.load(manifest);
    throw new Error("Missing adapter unexpectedly succeeded");
  } catch (error) {
    check(error.code === "unsupported","Correct fallback error");
    document.querySelector("#fallback").hidden = false;
  } finally { engine.dispose(); }
  report.fallback = true;
}
document.querySelector("#result").textContent = JSON.stringify(report);
