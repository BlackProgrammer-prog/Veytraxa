import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadOrbitTransform, loadBakedOrbitTransform } from "veytraxa/animation/wasm";
import { createEngine } from "veytraxa";

assert.equal(typeof createEngine, "function");
const base = "https://sdk.test";
const resources = new Map();
for (const name of ["animation_base", "animation_extra"]) {
  const relative = `/wasm/${name}.wasm`;
  resources.set(relative, await readFile(new URL(import.meta.resolve(`veytraxa${relative}`))));
}
const requests = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  requests.push(url.pathname);
  return new Response(resources.get(url.pathname), { headers: { "content-type": "application/wasm" } });
};
try {
  assert.deepEqual(requests, []);
  const matrix = new Float32Array(16);
  const orbit = await loadOrbitTransform(new URL("/wasm/animation_base.wasm", base), base);
  orbit(0, Math.PI / 2, 0, matrix);
  assert.ok(Math.abs(matrix[8] - 1) < 1e-6);
  assert.deepEqual(requests, ["/wasm/animation_base.wasm"]);
  const baked = await loadBakedOrbitTransform(new URL("/wasm/animation_extra.wasm", base), base);
  baked([0, 1], [1, 0], 0.5, 0, 0, matrix);
  assert.ok(Math.abs(matrix[8] - Math.SQRT1_2) < 1e-6);
  assert.equal(requests.length, 2);
} finally {
  globalThis.fetch = originalFetch;
}
console.log(`Verified packed WASM on ${process.platform}/${process.arch}`);
