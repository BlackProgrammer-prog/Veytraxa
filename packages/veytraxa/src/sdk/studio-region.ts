import {
  Camera, HalfFloatType, Mesh, PlaneGeometry, Scene, ShaderMaterial,
  Vector4, WebGLRenderTarget,
} from "three";
import type { Object3D, PerspectiveCamera, WebGLRenderer } from "three";

/** Fixed-camera compositor. All moving geometry, shadows and refraction rays must fit inside the region. */
export function createStudioRegion(renderer: WebGLRenderer, source: Scene,
  camera: PerspectiveCamera, subject: Object3D, region: readonly [number, number, number, number],
) {
  const [left, top, regionWidth, regionHeight] = region;
  if (![...region].every(Number.isFinite) || left < 0 || top < 0 ||
      regionWidth <= 0 || regionHeight <= 0 || left + regionWidth > 1 || top + regionHeight > 1)
    throw new RangeError("Invalid studio region");

  const plate = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
  const detail = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  const cropCamera = camera.clone();
  const composite = new Scene();
  const displayCamera = new Camera();
  const geometry = new PlaneGeometry(2, 2);
  const material = new ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { plate: { value: plate.texture }, detail: { value: detail.texture }, rect: { value: new Vector4() } },
    vertexShader: `
      varying vec2 coord;
      void main() {
        coord = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 coord;
      uniform sampler2D plate;
      uniform sampler2D detail;
      uniform vec4 rect;
      void main() {
        vec2 uvDetail = (coord - rect.xy) / rect.zw;
        bool inside = all(greaterThanEqual(uvDetail, vec2(0.0))) && all(lessThan(uvDetail, vec2(1.0)));
        gl_FragColor = inside ? texture2D(detail, uvDetail) : texture2D(plate, coord);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  composite.add(quad);

  let width = 0, height = 0, disposed = false;
  function refresh(w: number, h: number) {
    const x = Math.floor(left * w);
    const y = Math.floor(top * h);
    const cw = Math.ceil((left + regionWidth) * w) - x;
    const ch = Math.ceil((top + regionHeight) * h) - y;
    detail.setSize(cw, ch);
    plate.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    cropCamera.copy(camera);
    cropCamera.setViewOffset(w, h, x, y, cw, ch);
    material.uniforms.rect?.value.set(x / w, 1 - (y + ch) / h, cw / w, ch / h);
    const visible = subject.visible;
    try {
      subject.visible = false;
      renderer.setRenderTarget(plate);
      renderer.render(source, camera);
    } finally { subject.visible = visible; }
    width = w;
    height = h;
  }
  return {
    render() {
      if (disposed) throw new Error("Studio compositor has been disposed");
      const target = renderer.getRenderTarget();
      const canvas = renderer.domElement;
      try {
        if (width !== canvas.width || height !== canvas.height) refresh(canvas.width, canvas.height);
        renderer.setRenderTarget(detail);
        renderer.render(source, cropCamera);
        renderer.setRenderTarget(null);
        renderer.render(composite, displayCamera);
      } finally { renderer.setRenderTarget(target); }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geometry.dispose();
      material.dispose();
      detail.dispose();
      plate.dispose();
    },
  };
}
