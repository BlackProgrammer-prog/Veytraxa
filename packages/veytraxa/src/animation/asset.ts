import type { AnimationAssetCache } from "./asset-cache.js";

export interface AnimationAsset {
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
}

export async function fetchAnimationAsset(
  descriptor: AnimationAsset,
  manifestUrl: URL,
  file: string,
  maximum: number,
  request: typeof fetch,
  signal?: AbortSignal,
  cache?: AnimationAssetCache,
): Promise<Uint8Array<ArrayBuffer>> {
  const localHttp =
    manifestUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(manifestUrl.hostname);
  const { bytes, sha256 } = descriptor;
  if (
    !(manifestUrl.protocol === "https:" || localHttp) ||
    manifestUrl.username ||
    manifestUrl.password ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    !/^[a-z0-9.-]+$/.test(file) ||
    !file.includes(sha256) ||
    descriptor.file !== file ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > maximum
  )
    throw new Error("Untrusted animation asset");
  const url = new URL(file, manifestUrl);
  signal?.throwIfAborted();
  const cached = cache ? await cache.match(url) : undefined;
  signal?.throwIfAborted();
  if (cached && cache) {
    try {
      const verified = await readVerified(cached, descriptor, signal);
      await cache.store(url, verified, false);
      return verified;
    } catch (error) {
      if (signal?.aborted) throw error;
      await cache.evict(url);
    }
  }
  const response = await request(url, {
    ...(signal ? { signal } : {}),
    redirect: "error",
    mode: "same-origin",
  });
  const verified = await readVerified(response, descriptor, signal);
  await cache?.store(url, verified, true);
  return verified;
}

async function readVerified(
  response: Response,
  descriptor: AnimationAsset,
  signal?: AbortSignal,
) {
  const { bytes, sha256 } = descriptor;
  if (!response.ok || !response.body)
    throw new Error("Animation asset unavailable");
  const reader = response.body.getReader();
  const buffer = new Uint8Array(bytes);
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > bytes)
        throw new Error("Animation asset exceeds declared size");
      buffer.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (length !== bytes) throw new Error("Incomplete animation asset");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  const actual = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (actual !== sha256) throw new Error("Animation asset integrity mismatch");
  signal?.throwIfAborted();
  return buffer;
}
