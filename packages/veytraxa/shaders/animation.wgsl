struct State {
  viewport: vec2f,
  offset: vec2f,
  tick: u32,
  tracks: u32,
  layer_base: u32,
  _pad: u32,
}

@group(0) @binding(0) var<storage, read> data: array<i32>;
@group(0) @binding(1) var<storage, read_write> computed: array<i32>;
@group(0) @binding(2) var<storage, read> sampled: array<i32>;
@group(0) @binding(3) var<uniform> state: State;

@compute @workgroup_size(64)
fn evaluate(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= state.tracks) { return; }
  let descriptor = id.x * 4u;
  let start = u32(data[descriptor]);
  let step = data[descriptor + 2u];
  let tick = i32(state.tick);
  var left = 0u;
  var right = u32(data[descriptor + 1u]) - 1u;
  if (step > 0) {
    left = u32(tick / step);
  } else {
    while (left + 1u < right) {
      let middle = (left + right) / 2u;
      if (data[start + 2u * middle] <= tick) { left = middle; }
      else { right = middle; }
    }
  }
  let a = start + left * 2u;
  let u = data[a + 1u];
  if (data[descriptor + 3u] == 0) {
    computed[id.x] = u;
    return;
  }
  let t0 = data[a];
  let t1 = data[a + 2u];
  let v = data[a + 3u];
  let den = t1 - t0;
  let numerator = u * (t1 - tick) + v * (tick - t0);
  let quotient = numerator / den;
  let remainder = numerator % den;
  // Round to the nearest integer, with ties toward positive infinity.
  var correction = 0;
  if (2 * remainder >= den) { correction = 1; }
  if (2 * remainder < -den) { correction = -1; }
  computed[id.x] = quotient + correction;
}

fn channel(code: i32) -> f32 {
  if (code < 32768) { return f32(code) / 16.0; }
  return f32(sampled[u32(code - 32768)]) / 16.0;
}

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) point: vec2f,
  @location(1) @interpolate(flat) half_extent: vec2f,
  @location(2) @interpolate(flat) fill: vec4f,
  @location(3) @interpolate(flat) stroke: vec4f,
  @location(4) @interpolate(flat) half_stroke: f32,
  @location(5) @interpolate(flat) shape: i32,
}

@vertex
fn vertex(@builtin(vertex_index) vertex_id: u32, @builtin(instance_index) index: u32) -> Varyings {
  let quad = array<vec2f, 6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),
                            vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
  let layer = state.layer_base + 8u * index;
  let style = data[layer + 7u];
  var center = vec2f(channel(data[layer]), channel(data[layer+1u])) + state.offset;
  let size = channel(data[layer+2u]);
  var extent = vec2f(size, size);
  if (style == 0) {
    extent = 0.5 * vec2f(size, channel(data[layer+3u]));
    center += extent;
  }
  let half_stroke = f32(data[layer+6u]) / 32.0;
  let offset = quad[vertex_id] * (extent + half_stroke + 1.0);
  let ndc = (center + offset) * 2.0 / state.viewport - 1.0;
  return Varyings(vec4f(ndc.x, -ndc.y, 0, 1), offset, extent,
    unpack4x8unorm(bitcast<u32>(data[layer+4u])),
    unpack4x8unorm(bitcast<u32>(data[layer+5u])), half_stroke, style);
}

@fragment
fn fragment(input: Varyings) -> @location(0) vec4f {
  let q = abs(input.point) - input.half_extent;
  var distance = length(max(q, vec2f(0))) + min(max(q.x, q.y), 0.0);
  if (input.shape == 1) { distance = length(input.point) - input.half_extent.x; }
  let fill_alpha = input.fill.a * clamp(0.5-distance, 0.0, 1.0);
  var stroke_alpha = 0.0;
  if (input.half_stroke > 0.0) {
    stroke_alpha = input.stroke.a * (clamp(0.5-distance+input.half_stroke,0.0,1.0) -
      clamp(0.5-distance-input.half_stroke,0.0,1.0));
  }
  let under = fill_alpha * (1.0 - stroke_alpha);
  return vec4f(input.stroke.rgb * stroke_alpha + input.fill.rgb * under, stroke_alpha + under);
}
