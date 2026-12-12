struct Globals {
  model: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var tile_sampler: sampler;
@group(0) @binding(2) var tiles: texture_2d<f32>;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) normal: vec3<f32>,
}

@vertex
fn vertex_main(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
) -> VertexOut {
  let world = globals.model * vec4<f32>(position, 1.0);
  let depth = 4.25 - world.z;
  // Fixed camera facing -Z, 16:9 viewport, near 0.1 and far 20.
  var out: VertexOut;
  out.position = vec4<f32>(world.x * 1.265625, world.y * 2.25, (depth - 0.1) * (20.0 / 19.9), depth);
  out.uv = uv;
  out.normal = (globals.model * vec4<f32>(normal, 0.0)).xyz;
  return out;
}

@fragment
fn fragment_main(in: VertexOut) -> @location(0) vec4<f32> {
  let diffuse = max(dot(normalize(in.normal), normalize(vec3<f32>(0.6, 0.8, 1.2))), 0.0);
  let color = textureSample(tiles, tile_sampler, in.uv).rgb;
  return vec4<f32>(color * (0.32 + 0.68 * diffuse), 1.0);
}
