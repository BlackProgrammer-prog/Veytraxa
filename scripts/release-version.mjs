import { readFile } from "node:fs/promises";

const [tag, manifestPath] = process.argv.slice(2);
const release = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?)$/.exec(tag ?? "");
if (!release) throw new Error("Expected vMAJOR.MINOR.PATCH with an optional alpha, beta, or rc suffix");
const { name, version } = JSON.parse(await readFile(manifestPath, "utf8"));
if (name !== "veytraxa" || version !== release[1])
  throw new Error(`The tag ${tag} must match the veytraxa package version (${name}@${version})`);
process.stdout.write(version.includes("-") ? "next" : "latest");
