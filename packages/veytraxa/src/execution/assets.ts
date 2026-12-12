import type { AnimationAsset } from "../animation/asset.js";
import { fetchAnimationAsset } from "../animation/asset.js";

class TransientTransfer extends Error {}

export async function fetchExecutionAsset(
  descriptor: AnimationAsset,
  role:
    | "parameters"
    | "positions"
    | "particles"
    | "data-points"
    | "data-edges"
    | "data-labels"
    | "data-shader",
  manifestUrl: URL,
  maximum: number,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const shader = role === "particles" || role === "data-shader";
  const name = `${role}-${descriptor.sha256}.${shader ? "wgsl" : "vxb"}`;
  const checked: typeof fetch = async (input, init) => {
    let response: Response;
    try {
      response = await request(input, init);
    } catch (error) {
      signal.throwIfAborted();
      throw new TransientTransfer("Execution asset network failure", {
        cause: error,
      });
    }
    const fail = async (error: Error) => {
      await response.body?.cancel().catch(() => undefined);
      throw error;
    };
    if ([429, 502, 503, 504].includes(response.status))
      return fail(
        new TransientTransfer(`Execution asset HTTP ${response.status}`),
      );
    if (response.status !== 200)
      return fail(new Error(`Execution asset HTTP ${response.status}`));
    const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (mime !== (shader ? "text/wgsl" : "application/octet-stream"))
      return fail(new Error("Unexpected execution asset MIME type"));
    if (response.headers.get("content-length") !== String(descriptor.bytes))
      return fail(new Error("Unexpected execution asset Content-Length"));
    if (response.headers.has("content-encoding"))
      return fail(new Error("Unexpected execution asset content encoding"));
    return response;
  };
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await fetchAnimationAsset(
        descriptor,
        manifestUrl,
        name,
        maximum,
        checked,
        signal,
      );
    } catch (error) {
      if (!(error instanceof TransientTransfer) || attempt !== 0) throw error;
    }
  }
}
