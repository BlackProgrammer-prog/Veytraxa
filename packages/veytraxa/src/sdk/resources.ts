import type { DataPlan } from "../execution/data-model.js";
import { assertDataPlan } from "../execution/data-model.js";

export function compiledManifestUrl(input: string | URL, base: string | URL) {
  const url = new URL(input, base);
  const local =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.origin !== new URL(base).origin ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !local)
  ) {
    throw new TypeError(
      "Use a trusted same-origin compiled manifest on HTTPS or loopback",
    );
  }
  return url;
}

export async function readDataPlan(
  url: URL,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const response = await request(url, {
    signal,
    redirect: "error",
    mode: "same-origin",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Compiled manifest unavailable (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  let length = 0;
  let json = "";
  const decode = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > 128 * 1024)
        throw new RangeError("Compiled manifest exceeds 128 KiB");
      json += decode.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const plan = JSON.parse(json + decode.decode()) as DataPlan;
  assertDataPlan(plan);
  return plan;
}
