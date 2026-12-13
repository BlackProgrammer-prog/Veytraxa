# GPU circle animation

The optional WebGL2 renderer handles fixed-radius, unstroked circles with hex fills. Import `bakeCircleAtlas` from `veytraxa/animation/circle-atlas` at build time. Give it a compiled `AnimationPlan` and serve its little-endian RG16I position atlas alongside that exact plan. At runtime, pass the trusted plan and the fetched `ArrayBuffer` to `createWebGLCircleRenderer` from `veytraxa/animation/circles-webgl`.

The renderer owns a dedicated, fixed-size WebGL2 context. The canvas aspect ratio must match the plan. Call `draw(tick)` and `dispose()` on teardown. Bounds on atlas size, texture dimensions, and hardware point size are checked at setup. Applications can use the general Canvas 2D player for other shapes, changing radii and strokes. The optional module is separate from the default rendering path.

At build time, the existing sampler produces fixed-point x/y positions for every tick. At runtime, the vertex shader looks up positions by tick and layer. Instancing repeats the plan across independently phase-shifted tiles with one draw and no per-frame coordinate upload. The 2,048-circle, 480-tick test needs 3.75 MiB of raw atlas data in addition to the plan. This is a startup and memory trade-off for reducing frame work.

The approach adapts animation textures and hardware instancing as described in [GPU Gems 3](https://developer.nvidia.com/gpugems/gpugems3/part-i-geometry/chapter-2-animated-crowd-rendering). Batch-level work and packed coordinates are also discussed in [Schütz, Kerbl and Wimmer](https://arxiv.org/abs/2204.01287). This renderer uses fixed-function WebGL2 point rasterization.
