import { assertCircleAtlasPlan } from "./circle-atlas.js";
import { unitsPerPixel } from "./runtime.js";
import type { AnimationPlan } from "./runtime.js";

const vertex = `#version 300 es
precision highp float;
precision highp int;
uniform highp isampler2D atlas;
uniform ivec3 layoutInfo;
uniform int tick;
uniform int phase;
uniform float scale;
uniform vec2 viewport;
uniform vec2 tileSize;
in float radius;
in vec4 ink;
out vec4 color;
void main() {
  int tile = gl_InstanceID;
  int row = (tick + tile * phase) % layoutInfo.z;
  vec2 point = vec2(texelFetch(atlas, ivec2(gl_VertexID, row), 0).rg) * scale;
  vec2 offset = vec2(tile % layoutInfo.x, tile / layoutInfo.x) * tileSize;
  vec2 clip = (point + offset) * 2.0 / viewport - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = radius * scale * 2.0;
  color = ink;
}
`;
const fragment = `#version 300 es
precision highp float;
in vec4 color;
out vec4 outColor;
void main() {
  float edge = 1.0 - length(2.0 * gl_PointCoord - 1.0);
  outColor = vec4(color.rgb, color.a * smoothstep(0.0, max(fwidth(edge), 0.001), edge));
}
`;

export function createWebGLCircleRenderer(
  gl: WebGL2RenderingContext,
  plan: AnimationPlan,
  atlas: ArrayBuffer,
  options: { grid?: number; phaseTicks?: number } = {},
) {
  assertCircleAtlasPlan(plan);
  const { grid = 1, phaseTicks = 0 } = options;
  if (!Number.isSafeInteger(grid) || grid < 1 || grid > 16 ||
      !Number.isSafeInteger(phaseTicks) || phaseTicks < 0 || phaseTicks >= plan.durationTicks)
    throw new RangeError("Invalid circle renderer grid or phase");
  const count = plan.layers.length;
  const ticks = plan.durationTicks;
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (count > limit || ticks > limit || atlas.byteLength !== count * ticks * 4)
    throw new RangeError("Circle atlas exceeds the device limit or has the wrong length");
  const scale = gl.drawingBufferWidth / grid / plan.width / unitsPerPixel;
  if (!Number.isFinite(scale) || scale <= 0 ||
      gl.drawingBufferWidth * plan.height !== gl.drawingBufferHeight * plan.width)
    throw new RangeError("Circle renderer requires a matching canvas aspect ratio");

  const style = new Float32Array(count * 5);
  const pointLimits = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
  for (const [i, layer] of plan.layers.entries()) {
    if (!("value" in layer.size)) throw new TypeError("Expected a fixed radius");
    const diameter = layer.size.value * scale * 2;
    if (diameter < Number(pointLimits[0]) || diameter > Number(pointLimits[1]))
      throw new RangeError("Circle diameter exceeds the supported point size");
    const hex = layer.fill.slice(1).padEnd(8, "f");
    style[i * 5] = layer.size.value;
    for (let c = 0; c < 4; c++) style[i * 5 + c + 1] = parseInt(hex.slice(2*c, 2*c+2), 16) / 255;
  }

  const resources: (() => void)[] = [];
  let disposed = false;
  function dispose() {
    disposed = true;
    for (const release of resources.splice(0).reverse()) release();
  }
  const register = <T>(resource: T | null, free: (resource: T) => void): T => {
    if (!resource) throw new Error("Unable to allocate circle renderer resources");
    resources.push(() => free(resource));
    return resource;
  };
  try {
    const program = register(gl.createProgram(), p => gl.deleteProgram(p));
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = register(gl.createShader(kind), s => gl.deleteShader(s));
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Circle shader compilation failed");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Circle shader linking failed");
    gl.useProgram(program);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const timestamp = uniform("tick");
    const texture = register(gl.createTexture(), t => gl.deleteTexture(t));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const endianProbe = new Uint8Array(new Uint16Array([1]).buffer);
    const points = new Int16Array(atlas);
    if (endianProbe[0] !== 1) {
      const encoded = new DataView(atlas);
      const native = new Int16Array(points.length);
      for (let i = 0; i < native.length; i++) native[i] = encoded.getInt16(i * 2, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16I, count, ticks, 0, gl.RG_INTEGER, gl.SHORT, native);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16I, count, ticks, 0, gl.RG_INTEGER, gl.SHORT, points);
    }
    const vao = register(gl.createVertexArray(), v => gl.deleteVertexArray(v));
    gl.bindVertexArray(vao);
    const buffer = register(gl.createBuffer(), b => gl.deleteBuffer(b));
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, style, gl.STATIC_DRAW);
    for (const [name, size, offset] of [["radius", 1, 0], ["ink", 4, 4]] as const) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 20, offset);
    }
    gl.uniform1i(uniform("atlas"), 0);
    gl.uniform3i(uniform("layoutInfo"), grid, count, ticks);
    gl.uniform1i(uniform("phase"), phaseTicks);
    gl.uniform1f(uniform("scale"), scale);
    gl.uniform2f(uniform("viewport"), gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2f(uniform("tileSize"), gl.drawingBufferWidth / grid, gl.drawingBufferHeight / grid);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Circle renderer setup failed");

    // This renderer owns the state of a dedicated, fixed-size canvas context.
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    return {
      draw(tick: number) {
        if (disposed || gl.isContextLost()) throw new Error("Circle renderer context unavailable");
        if (!Number.isFinite(tick)) throw new RangeError("Invalid animation tick");
        const row = ((Math.trunc(tick) % ticks) + ticks) % ticks;
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1i(timestamp, row);
        gl.drawArraysInstanced(gl.POINTS, 0, count, grid * grid);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
