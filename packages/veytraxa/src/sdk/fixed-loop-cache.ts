import {
  Camera, FramebufferTexture, Mesh, NearestFilter, PlaneGeometry, Scene,
  ShaderMaterial,
} from "three";

import type { WebGLRenderer } from "three";

export interface FixedLoopCacheOptions {
  poseCount: number;
  byteBudget: number;
}

/** Caches deterministic canvas frames for one loop. Draw synchronously to the default framebuffer. */
export function createFixedLoopCache(
  renderer: WebGLRenderer,
  { poseCount, byteBudget }: FixedLoopCacheOptions,
) {
  if (!Number.isSafeInteger(poseCount) || poseCount < 1 ||
      !Number.isSafeInteger(byteBudget) || byteBudget < 0) {
    throw new RangeError("Invalid fixed-loop cache limits");
  }
  if (renderer.getRenderTarget() !== null) {
    throw new Error("Fixed-loop cache requires the default framebuffer");
  }
  const canvas = renderer.domElement;
  const frames = new Map<number, FramebufferTexture>();
  const geometry = new PlaneGeometry(2, 2);
  const material = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: { frame: { value: null } },
    vertexShader: `
      varying vec2 coord;
      void main() {
        coord = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 coord;
      uniform sampler2D frame;
      void main() { gl_FragColor = texture2D(frame, coord); }
    `,
  });
  const scene = new Scene();
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);
  const camera = new Camera();
  let width = 0, height = 0, disposed = false;

  function clear() {
    material.uniforms.frame!.value = null;
    for (const texture of frames.values()) texture.dispose();
    frames.clear();
  }

  canvas.addEventListener("webglcontextlost", clear);

  return {
    render(phase: number, draw: (phase: number) => void) {
      if (disposed) throw new Error("Fixed-loop cache has been disposed");
      if (!Number.isFinite(phase)) throw new RangeError("Invalid loop phase");
      if (renderer.getRenderTarget() !== null) throw new Error("Fixed-loop cache requires the default framebuffer");
      if (width !== canvas.width || height !== canvas.height) {
        clear();
        width = canvas.width;
        height = canvas.height;
      }
      if (width === 0 || height === 0 || poseCount > Math.floor(byteBudget / (width * height * 4)) || renderer.getContext().isContextLost()) {
        draw(phase);
        return { hit: false, size: 0, capacity: 0 };
      }
      const index = ((Math.round((phase % 1) * poseCount) % poseCount) + poseCount) % poseCount;
      const cached = frames.get(index);
      if (cached) {
        material.uniforms.frame!.value = cached;
        renderer.render(scene, camera);
      } else {
        draw(index / poseCount);
        const texture = new FramebufferTexture(width, height);
        texture.minFilter = NearestFilter;
        texture.magFilter = NearestFilter;
        renderer.copyFramebufferToTexture(texture);
        frames.set(index, texture);
      }
      return { hit: Boolean(cached), size: frames.size, capacity: poseCount };
    },
    invalidate: clear,
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", clear);
      clear();
      geometry.dispose();
      material.dispose();
    },
  };
}
