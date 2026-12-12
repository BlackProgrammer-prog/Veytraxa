export function assetFixture() {
  const values = [
    new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    new Uint8Array(12),
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    new Float32Array([0, 0, 0, 0, 0, 0, 0, .5, 0]),
    new Float32Array([0, 1]),
    new Float32Array([0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]),
    new Float32Array([0, 1]),
  ];
  let offset = 0;
  const bufferViews = values.map((value) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: value.byteLength };
    offset += value.byteLength;
    return view;
  });
  const bytes = new Uint8Array(offset);
  values.forEach((value, i) => bytes.set(new Uint8Array(value.buffer), bufferViews[i].byteOffset));
  const accessors = [
    [5126, "VEC3", 3, [-1,-1,0], [1,1,0]], [5121, "VEC4", 3],
    [5126, "VEC4", 3], [5126, "VEC3", 3, [0,0,0], [0,.5,0]],
    [5126, "SCALAR", 2, [0], [1]], [5126, "VEC4", 2], [5126, "SCALAR", 2],
  ].map(([componentType,type,count,min,max], bufferView) => ({ componentType,type,count,bufferView,
      ...(min ? {min,max} : {}) }));
  const gltf = {
    asset:{version:"2.0"}, scene:0, scenes:[{nodes:[0,1]}], buffers:[{byteLength:bytes.length}],
    accessors, bufferViews, nodes:[{mesh:0,skin:0,name:"mesh"},{name:"bone"}], skins:[{joints:[1]}],
    meshes:[{weights:[0],primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2},targets:[{POSITION:3}]}]}],
    animations:[{ name:"test", samplers:[{input:4,output:5},{input:4,output:6}],
      channels:[{sampler:0,target:{node:1,path:"rotation"}},{sampler:1,target:{node:0,path:"weights"}}]}],
  };
  return { gltf, bytes };
}

export function asGlb(json, bytes) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const size = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const output = new Uint8Array(28 + size + bytes.length);
  const view = new DataView(output.buffer);
  [0x46546c67,2,output.byteLength,size,0x4e4f534a].forEach((value,i) => view.setUint32(i*4,value,true));
  output.fill(32,20,20+size);
  output.set(jsonBytes,20);
  view.setUint32(20+size,bytes.length,true);
  view.setUint32(24+size,0x004e4942,true);
  output.set(bytes,28+size);
  return output.buffer;
}
