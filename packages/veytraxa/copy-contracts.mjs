import { copyFile } from "node:fs/promises";
for (const name of [
  "manifest.schema.json",
  "policy.defaults.json",
  "animation-ir.schema.json",
  "execution-scene.schema.json",
  "data-scene.schema.json",
]) {
  await copyFile(
    new URL(`../../contracts/${name}`, import.meta.url),
    new URL(`./dist/${name}`, import.meta.url),
  );
}
