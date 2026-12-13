# Static GLB batching

Import `batchRigidModel(root)` from `veytraxa/three/rigid-batching` after loading and positioning a rigid model. Use it when descendants do not animate independently. It combines compatible opaque leaf meshes with the same material and attribute layout, baking their transforms relative to the model root. The root can still move as a unit. Transparent and transmissive materials, animated shapes, instanced and skinned meshes remain separate. Dispose the returned batch handle before disposing the original model.

The technique follows [GPU Gems geometry batching](https://developer.nvidia.com/gpugems/gpugems2/part-i-geometric-complexity/chapter-3-inside-geometry-instancing) and the static mesh merging approach described by [meshoptimizer](https://github.com/zeux/meshoptimizer/tree/master/gltf). Batching cuts submission overhead when draw calls dominate and can reduce culling granularity.

For the local Car Concept turntable on Intel UHD 770, full-quality batching reduced Three.js-reported frame draws from 220 to 68 at the same reported triangle count. Full-quality 4K frame time remained about 60 ms because pixel work dominated. An optional demo-only preset reduces the glass transmission buffer to half width and half height, lowering the median to 37.2–37.7 ms. The output remains 4K and its glass pass trades detail for speed. It is an explicit quality choice.
