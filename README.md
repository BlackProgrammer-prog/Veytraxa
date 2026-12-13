# Veytraxa

Veytraxa is a TypeScript SDK for compiler-driven web graphics. Compile point clouds, graph data, or 2D timelines with Node.js. Then load the generated assets in a browser with standalone WebGPU, React, Next.js, or an existing Three.js application.

**Current version:** `0.1.0-rc.2` · **License:** MIT · **Install:** build and pack from source

## Quick start

Use Node.js 24.17.0, Bash, and Rustup for the pinned Rust toolchain. From a fresh checkout:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm build

packed=$(mktemp -d)
work=$(mktemp -d)
npm pack ./packages/veytraxa --pack-destination "$packed"
bash examples/examples/prepare-clean-apps.sh "$packed/veytraxa-0.1.0-rc.2.tgz" "$work"
(cd "$work/standalone" && PORT=4301 node server.mjs)
```

Open **http://127.0.0.1:4301/** to draw a point cloud, fetch the remaining chunks, move a point, and play a compiled Canvas 2D animation. The example installer creates separate applications from the packed tarball.

## Build and render your own data

Install the packed tarball in your application, then run:

```bash
npx --no-install veytraxa compile-data --input scene.json --out public/cloud
```

See the [scene schema](contracts/data-scene.schema.json) and [fixture generator](examples/examples/shared/fixtures.mjs) for input examples. Start graphics after the page content is available:

```js
import { createEngine } from "veytraxa";

export async function mountCloud(canvas, showPreview) {
  const engine = createEngine({ canvas, onDeviceLost: showPreview });
  try {
    const scene = await engine.load("/cloud/data.json", { initialChunks: 1 });
    scene.render();
    return { scene, dispose: () => engine.dispose() };
  } catch (error) {
    engine.dispose();
    showPreview(error);
  }
}
```

Call `scene.loadAll()` and render again when more detail is needed. Call `dispose()` on unmount. Serve trusted compiled manifests over HTTPS or loopback. Serve VXB as `application/octet-stream` and WGSL as `text/wgsl`, with correct content lengths and no HTTP content encoding. The supplied server shows these headers.

## Integration paths

| Entry point | Use it for |
| --- | --- |
| `veytraxa` | Native WebGPU data scenes, point picking and updates |
| `veytraxa/animation` | Compiled Canvas 2D timelines driven by your own loop |
| `veytraxa/animation/wasm` | On-demand Rust orbit and baked-pose transforms |
| `veytraxa/react` | Canvas lifecycle, loading state and fallback UI |
| `veytraxa/next` | Node prebuild that compiles and publishes static scene assets |
| `veytraxa/three` | Progressive point geometry in a host-owned Three.js scene |
| `veytraxa/three/gltf` | Controlled glTF/GLB assets with native skeletal and morph animation |

See the [integration examples](examples/examples/README.md), [package API overview](packages/veytraxa/README.md), and [resource ownership decision](docs/0018-sdk-gltf-and-borrowed-device.md). React and Three.js are optional peers. The host owns the render loop, application UI and any device it passes in.

## Compatibility and scope

The packed SDK was tested with React 19.3.1, Next.js 16.5.1 and Three.js r182. Native WebGPU ran on Windows Chrome with Intel UHD 770 and Chromium with SwiftShader. Firefox and WebKit engine smoke tests exercised WebGL and fallback, including mobile emulation. Native Safari and physical phones are pending. The Three.js adapter can use a host-owned WebGPU device. Arbitrary GPUBuffer import into Three.js geometry is outside this API.

## Contributing

See the [contribution guide](CONTRIBUTING.md), [security policy](SECURITY.md), and [third-party notices](packages/veytraxa/THIRD_PARTY_NOTICES.md).

## npm releases

Consumers install the compiled JS/WASM package without a Rust toolchain.
CI verifies packed installation on Linux, Windows and macOS and publishes
version tags through npm Trusted Publishing. See the [release guide](docs/npm-release.md).

## SDK guide

[HTML integration guide](packages/veytraxa/docs/index.html) covers installation, Rust WASM, Three.js and the optional rendering paths.
