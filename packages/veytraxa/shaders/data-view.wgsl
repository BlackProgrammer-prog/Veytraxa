const sceneKind = DATA_SCENE_KIND;
struct View {
  x: vec4f,
  y: vec4f,
  constraints: vec4f,
  pixel: vec4f,
};
struct Point {
  location: vec4f,
  time: vec4f,
};
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
};
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> points: array<Point>;
@group(0) @binding(2) var<storage, read> edges: array<vec2u>;

fn project(p: Point) -> vec2f {
  let world = vec4f(p.location.xyz, 1);
  return vec2f(dot(view.x,world), dot(view.y,world));
}
fn visible(p: Point) -> bool {
  return p.location.w >= view.constraints.x && p.location.w <= view.constraints.y &&
    p.time.x >= view.constraints.z && p.time.x <= view.constraints.w;
}

@vertex
fn pointVertex(@builtin(vertex_index) vertexId: u32, @builtin(instance_index) index: u32) -> Vertex {
  let p = points[index];
  let corners = array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),
                             vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
  let selected = f32(index) == view.pixel.z;
  let radius = select(select(1.7,2.4,sceneKind == 0),6.0,selected);
  let loc = project(p) + corners[vertexId] * view.pixel.xy * radius;
  let pos = select(vec2f(3,3),loc,visible(p));
  var color = vec4f(.29,.77,.83,1);
  if (sceneKind == 0 && p.location.z < 0) { color = vec4f(.90,.55,.44,1); }
  if (sceneKind == 2) {
    let light = clamp(p.location.w / 3000.0,0.0,1.0);
    color = vec4f(.20 + light*.77,.35 + light*.51,.35 + light*.40,1);
  }
  return Vertex(vec4f(pos,0,1),select(color,vec4f(1,.80,.36,1),selected));
}

@vertex
fn edgeVertex(@builtin(vertex_index) vertexId: u32, @builtin(instance_index) index: u32) -> Vertex {
  let pair = edges[index];
  let a = points[pair.x];
  let b = points[pair.y];
  let p = select(project(a),project(b),vertexId==1);
  return Vertex(vec4f(select(vec2f(3,3),p,visible(a)&&visible(b)),0,1),vec4f(.22,.31,.43,1));
}

@fragment
fn paint(input: Vertex) -> @location(0) vec4f {
  return input.color;
}
