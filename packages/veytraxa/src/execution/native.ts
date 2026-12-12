import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface BackendCandidate {
  readonly name: "native-svg" | "canvas" | "webgpu";
  readonly playback: boolean;
  readonly seek: boolean;
  readonly initialBytes: number;
  readonly p95Ms: number;
}

// A deterministic compiler rule for measured candidates within an application budget.
export function chooseExecutionBackend(
  candidates: readonly BackendCandidate[],
  requirements: {
    requestedSeek: boolean;
    initialByteBudget: number;
    frameBudgetMs: number;
  },
): BackendCandidate | undefined {
  return candidates
    .filter(
      (candidate) =>
        candidate.playback &&
        (!requirements.requestedSeek || candidate.seek) &&
        Number.isSafeInteger(candidate.initialBytes) &&
        candidate.initialBytes >= 0 &&
        Number.isFinite(candidate.p95Ms) &&
        candidate.p95Ms >= 0 &&
        candidate.initialBytes <= requirements.initialByteBudget &&
        candidate.p95Ms <= requirements.frameBudgetMs,
    )
    .sort(
      (left, right) =>
        left.initialBytes - right.initialBytes ||
        left.p95Ms - right.p95Ms ||
        left.name.localeCompare(right.name),
    )[0];
}

export async function compileNativeSvg(input: string, output: string) {
  const size = (await stat(input)).size;
  if (!size || size > 1_048_576)
    throw new RangeError("SVG exceeds native image input bounds");
  const source = await readFile(input);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(source);
  if (
    source.length !== size ||
    !/^(?:\s*<\?xml[^?]*\?>)?\s*<svg(?:\s|>)/.test(text)
  )
    throw new Error("Expected an SVG document");
  const sha256 = createHash("sha256").update(source).digest("hex");
  const file = `animation-${sha256}.svg`;
  // SVG image mode supplies browser playback without allowing script execution or DOM seeking.
  const markup = `<!doctype html><meta charset="utf-8"><title>Animation preview</title><img alt="Animation preview" src="./${file}">`;
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, file), source, { flag: "wx" });
  await writeFile(resolve(output, "index.html"), markup, { flag: "wx" });
  return {
    file,
    sha256,
    sourceBytes: source.length,
    initialBodyBytes: source.length + Buffer.byteLength(markup),
    playback: true,
    seek: false,
  };
}
