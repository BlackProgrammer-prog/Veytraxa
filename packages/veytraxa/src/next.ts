import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { compileDataScene } from "./execution/data-compiler.js";

export interface NextDataBuildOptions {
  readonly input: string;
  readonly cacheDir: string;
  readonly publicDir: string;
  readonly slug: string;
}

/** Call from a Node prebuild script. Use a distinct cacheDir for each scene. */
export async function prepareNextDataScene(options: NextDataBuildOptions) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.slug))
    throw new TypeError("Invalid scene slug");
  const relative = `veytraxa/${options.slug}`;
  const output = resolve(options.publicDir, relative);
  const cache = resolve(options.cacheDir);
  const receipt = await compileDataScene(options.input, cache);
  const { plan } = receipt;
  await mkdir(output, { recursive: true });
  const assets = [
    ...plan.chunks,
    plan.ids,
    plan.shader,
    ...(plan.edges ? [plan.edges] : []),
  ];
  async function publish(file: string) {
    const temp = join(output, `.${randomUUID()}.tmp`);
    try {
      await copyFile(join(cache, file), temp);
      await rename(temp, join(output, file));
    } finally {
      await rm(temp, { force: true });
    }
  }
  await Promise.all([...new Set(assets.map((item) => item.file))].map(publish));
  await publish("data.json");
  return { ...receipt, manifestPath: `/${relative}/data.json` };
}
