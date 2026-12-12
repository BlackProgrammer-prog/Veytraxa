import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const entry = (app, specifier) => {
  const localRequire = createRequire(resolve(process.env.VTX_CLEAN, app, "package.json"));
  return import(pathToFileURL(localRequire.resolve(specifier)).href);
};

test("standalone root and runtime import under Node without browser globals or installed peers", async () => {
  const { createEngine, getGraphicsCapabilities } = await entry("standalone", "veytraxa");
  const runtime = await entry("standalone", "veytraxa/runtime");
  assert.equal(createEngine, runtime.createEngine);
  assert.deepEqual(getGraphicsCapabilities(), { secureContext: false, webgpu: false });
  const canvas = { ownerDocument: { baseURI: "http://localhost/" } };
  const engine = createEngine({ canvas, fetch: async () => new Response(null, { status: 404 }) });
  assert.throws(() => createEngine({ canvas }), /Canvas already owned/);
  await assert.rejects(engine.load("https://example.com/data.json"), /same-origin/);
  await assert.rejects(engine.load("/data.json"), { code: "unsupported" });
  engine.dispose();
  await assert.rejects(engine.load("/data.json"), { code: "closed" });
  createEngine({ canvas }).dispose();
});

test("data compiler cache is a packed Node-only entry and honors repeat builds", async () => {
  const { prepareNextDataScene } = await entry("standalone", "veytraxa/next");
  const dir = resolve(process.env.VTX_CLEAN, "standalone");
  const args = { input: resolve(dir, "inputs/cloud.json"), cacheDir: resolve(dir, ".cache-vtx/cloud"),
    publicDir: resolve(dir, "public"), slug: "cloud" };
  const receipt = await prepareNextDataScene(args);
  assert.equal(receipt.cacheHit, true);
  assert.equal(receipt.plan.pointCount, 4101);
  assert.equal(receipt.manifestPath, "/veytraxa/cloud/data.json");
  await assert.rejects(prepareNextDataScene({ ...args, slug: "../bad" }), /Invalid scene slug/);
});

test("browser build graphs exclude compiler, experimental modules, and unrelated peers", async () => {
  for (const app of ["standalone", "react", "three"]) {
    const graph = JSON.parse(await readFile(resolve(process.env.VTX_CLEAN, app, "graph.json")));
    const paths = Object.keys(graph.inputs);
    assert.ok(paths.some((path) => path.includes("node_modules/veytraxa/")));
    assert.ok(paths.every((path) => !/(?:node_modules\/ajv|execution\/data-compiler|dist\/next|dist\/optimization|personalization|dist\/policy)/.test(path)));
    if (app !== "three") assert.ok(paths.every((path) => !path.includes("node_modules/three")));
    if (app !== "react") assert.ok(paths.every((path) => !path.includes("node_modules/react")));
  }
});

test("Three adapter handles prefix, retry, edits, resource ownership and abort", async () => {
  const { createThreeAdapter } = await entry("three", "veytraxa/three");
  const local = createRequire(resolve(process.env.VTX_CLEAN, "three", "package.json"));
  const { Scene, PointsMaterial } = local("three");
  const parent = new Scene();
  const material = new PointsMaterial();
  let disposedMaterials = 0;
  material.addEventListener("dispose", () => disposedMaterials++);
  const dir = resolve(process.env.VTX_CLEAN, "three/public/veytraxa/cloud");
  let rejectNext = false;
  const request = async (item, init) => {
    init.signal.throwIfAborted();
    if (rejectNext) return new Response(null, { status: 403 });
    const data = await readFile(resolve(dir, new URL(item).pathname.split("/").pop()));
    const type = new URL(item).pathname.endsWith(".vxb") ? "application/octet-stream" : "application/json";
    return new Response(data, { headers: { "content-type": type, "content-length": data.length } });
  };
  const controller = new AbortController();
  const adapter = createThreeAdapter({ parent, material, fetch: request, baseUrl: "http://localhost/" });
  const cloud = await adapter.load("/data.json", { signal: controller.signal, initialChunks: 1 });
  assert.equal(parent.children[0], cloud.object);
  assert.equal(cloud.loadedPoints, 4096);
  rejectNext = true;
  await assert.rejects(cloud.loadAll(), /403/);
  assert.equal(cloud.loadedPoints, 4096);
  rejectNext = false;
  await Promise.all([cloud.loadAll(), cloud.loadAll()]);
  assert.equal(cloud.loadedPoints, 4101);
  assert.throws(() => cloud.updatePosition(4101, 0, 0, 0), RangeError);
  for (let i = 0; i < 100; ++i) cloud.updatePosition(0, 0.125, 0, 0);
  const position = cloud.object.geometry.getAttribute("position");
  assert.equal(position.getX(0), 0.125);
  assert.equal(position.updateRanges.length, 1);
  let disposedGeometries = 0;
  cloud.object.geometry.addEventListener("dispose", () => disposedGeometries++);
  controller.abort();
  adapter.dispose();
  assert.equal(disposedGeometries, 1);
  assert.equal(disposedMaterials, 0);
  assert.equal(parent.children.length, 0);
  await assert.rejects(cloud.loadAll(), { name: "AbortError" });
});
