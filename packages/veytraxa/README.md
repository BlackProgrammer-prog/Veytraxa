# Veytraxa SDK release candidate

Veytraxa compiles point, edge and animation inputs into browser assets. Use its independent WebGPU data renderer, the React adapter, a Node prebuild for Next.js, or the Three.js point-cloud companion.

```sh
npm install veytraxa@0.1.0-rc.3
npx --no-install veytraxa compile-data --input scene.json --out public/cloud
```

Serve the compiled output on HTTPS or loopback. Serve VXB as `application/octet-stream` and WGSL as `text/wgsl` with an accurate content length and no HTTP content encoding. Only accept manifests produced by your trusted build.

```js
import { createEngine } from "veytraxa";

const engine = createEngine({ canvas: document.querySelector("canvas") });
const scene = await engine.load("/cloud/data.json");
scene.render();
// Route or component teardown:
engine.dispose();
```

React 19 and Three.js r182 are optional peers. Import them through `veytraxa/react` and `veytraxa/three` only when needed. Run `veytraxa/next` in a Node prebuild. The SDK target is Node 24.17 and a secure WebGPU browser. The independent Canvas 2D animation runtime is available at `veytraxa/animation`. Render or request animation frames in the host, with an explicit reduced-motion policy. Preserve application content and a fallback during initialization.

The API is a release candidate. Existing research subpaths are available for historical callers with per-module compatibility limits. The Three adapter creates host-consumable point geometry and does not handle application-owned materials, renderers, or render loops. See the developer integration handoff for runnable examples and verification scope.


## Controlled glTF and shared device

```js
import { mountGltf } from "veytraxa/three/gltf";
const model = await mountGltf(trustedGlbArrayBuffer, { parent: threeScene });
model.mixer.clipAction(model.clips[0]).play();
// Advance the mixer from the host animation loop, then call model.dispose().
```

The optional subpath parses glTF 2.0 and GLB using Three.js GLTFLoader. It preserves native skeletal and morph tracks and uses caller-supplied blobs for relative external assets. It rejects arbitrary remote URLs and unsupported required extensions. The engine can also borrow a host GPUDevice via `createEngine({ canvas, device })`. With Three.js r182, the host may pass that device to WebGPURenderer. Each renderer owns its own allocations; device identity does not expose a Three.js API for importing Veytraxa GPU buffers.

## Rust WebAssembly animation

The package includes two independently served Rust animation kernels. Resolve the
assets from `veytraxa/wasm/animation_base.wasm` and
`veytraxa/wasm/animation_extra.wasm`, and serve them as `application/wasm`
on the same origin. Import the optional loader only in applications that use it.

```js
import { loadOrbitTransform } from "veytraxa/animation/wasm";
const update = await loadOrbitTransform(new URL("/wasm/animation_base.wasm", location.href), location.origin);
const matrix = new Float32Array(16);
update(0, 0.55, 0.15, matrix);
```

The optional `loadBakedOrbitTransform` loads a separate module for interpolating
baked sine/cosine pairs. The application owns the render loop and its matrix.

## SDK guide

[HTML integration guide](docs/index.html) covers fixed-loop caching, Studio rendering, rigid batching and the WebGL2 circle atlas.
