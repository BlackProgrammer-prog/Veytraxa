const positionLayout = PARTICLE_LAYOUT;

struct Control {
  size: vec2u,
  count: u32,
  changed: u32,
  tick: u32,
  limit: u32,
  selected: u32,
  reserved: u32,
};

@group(0) @binding(0) var<uniform> p: Control;
@group(0) @binding(1) var<storage, read_write> updated: array<vec2u>;
@group(0) @binding(2) var<storage, read> initial: array<u32>;
@group(0) @binding(3) var<storage, read> positions: array<vec2u>;

@compute @workgroup_size(256)
fn update(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= p.limit) { return; }
  var xy = vec2u((i * 197u + (i >> 4u)) % (p.size.x - 16u),
                (i * 419u + (i >> 6u)) % (p.size.y - 16u));
  if (positionLayout == 1) {
    xy = vec2u(initial[2u * i], initial[2u * i + 1u]);
  } else if (positionLayout == 2) {
    xy = vec2u(initial[i], initial[p.count + i]);
  }
  let dx = select(0u, p.tick % 5u, i < p.changed);
  updated[i] = vec2u(xy.x + dx, xy.y);
}

struct DrawOutput {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) selected: u32,
};

@vertex
fn vertex(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> DrawOutput {
  let corners = array<vec2f, 6>(vec2f(0,0), vec2f(4,0), vec2f(0,4),
                               vec2f(0,4), vec2f(4,0), vec2f(4,4));
  let local = (vec2f(positions[i]) + corners[v]) / vec2f(p.size);
  var output: DrawOutput;
  output.position = vec4f(local.x * 2 - 1, 1 - local.y * 2, 0, 1);
  output.selected = select(0u, 1u, p.selected == i);
  return output;
}

@fragment
fn fragment(input: DrawOutput) -> @location(0) vec4f {
  return select(vec4f(.5, .73, .8, 1), vec4f(1, .6, .2, 1), input.selected == 1u);
}
