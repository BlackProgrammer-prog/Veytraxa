import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const workspace = new URL("../../", import.meta.url);
const dist = new URL("./dist/wasm/", import.meta.url);
const artifacts = new URL("./target/", workspace);
execFileSync("cargo", [
  "build", "--locked", "--release", "--target", "wasm32-unknown-unknown",
  "--target-dir", fileURLToPath(artifacts),
], { cwd: fileURLToPath(workspace), stdio: "inherit" });
mkdirSync(dist, { recursive: true });
for (const name of ["animation_base", "animation_extra"]) {
  copyFileSync(new URL(`wasm32-unknown-unknown/release/${name}.wasm`, artifacts), new URL(`${name}.wasm`, dist));
}
