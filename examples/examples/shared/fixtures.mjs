import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareNextDataScene } from "veytraxa/next";
import { compileAnimation } from "veytraxa/animation/compiler";

const points = [[0, 0, 0, 10, 0, "origin"]];
for (let i = 1; i < 4101; i++) {
  const theta = i * 0.036;
  const radius = 0.2 + ((i % 90) / 140);
  points.push([radius * Math.cos(theta), radius * Math.sin(theta), 0, i % 20, i, `p-${i}`]);
}
const data = { schemaVersion: 1, kind: "events", width: 320, height: 240, points, edges: [] };
const animation = {
  schemaVersion: 1, width: 120, height: 64, ticksPerSecond: 60, durationTicks: 61,
  tracks: [{ id: "move", interpolation: "linear", keys: [[0, 256], [61, 1600]] }],
  layers: [{ id: "orb", shape: "circle", x: "move", y: 512, size: 128, fill: "#276c97", interactive: true }],
};
await mkdir("inputs", { recursive: true });
await writeFile("inputs/cloud.json", JSON.stringify(data));
await writeFile("inputs/animation.json", JSON.stringify(animation));
const config = { input: "inputs/cloud.json", cacheDir: ".cache-vtx/cloud", publicDir: "public", slug: "cloud" };
const first = await prepareNextDataScene(config);
const second = await prepareNextDataScene(config);
if (!second.cacheHit || first.plan.buildId !== second.plan.buildId) throw new Error("Compiler cache failed");
const animationDir = join("public", "veytraxa", "animation");
await compileAnimation("inputs/animation.json", animationDir);
console.log(JSON.stringify({ initialCacheHit: first.cacheHit, subsequentCacheHit: second.cacheHit,
  firstCompileMs: first.compileMs, subsequentCompileMs: second.compileMs, chunks: first.plan.chunks.length }));

if (process.argv.includes("--comparison")) {
  const positions = Buffer.alloc(points.length * 3 * Float32Array.BYTES_PER_ELEMENT);
  for (const [index, point] of points.entries()) {
    for (let axis = 0; axis < 3; axis++) positions.writeFloatLE(point[axis], (index * 3 + axis) * 4);
  }
  await writeFile("public/cloud-source.json", JSON.stringify(data));
  await writeFile("public/cloud-positions.bin", positions);
}
