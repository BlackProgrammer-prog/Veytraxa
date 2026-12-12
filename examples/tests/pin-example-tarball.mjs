import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const [version, tarball] = process.argv.slice(2);
const hash = createHash("sha512").update(await readFile(tarball)).digest("base64");
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
const entry = lock.packages["node_modules/veytraxa"];
if (entry?.resolved !== "file:veytraxa-sdk.tgz") throw new Error("Expected a local Veytraxa fixture dependency");
entry.version = version;
entry.integrity = `sha512-${hash}`;
await writeFile("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
