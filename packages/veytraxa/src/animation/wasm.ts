export type BakedOrbit = readonly [sine: number, cosine: number];

type Kernel = (...values: number[]) => number;
type ModuleName = "update_transform" | "interpolate";

async function loadKernel(url: URL, origin: string, method: ModuleName, signal?: AbortSignal) {
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.origin !== origin || (!local && url.protocol !== "https:") || url.username || url.password)
    throw new TypeError("Serve Veytraxa WASM on the application's secure origin");
  const response = await fetch(url, { redirect: "error", mode: "same-origin", ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`Animation WASM request failed: HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiateStreaming(response);
  signal?.throwIfAborted();
  const memory = instance.exports.memory;
  const kernel = instance.exports[method];
  if (!(memory instanceof WebAssembly.Memory) || typeof kernel !== "function")
    throw new TypeError("Unexpected Veytraxa WASM exports");
  return (values: number[], output: Float32Array) => {
    if (output.length < 16 || values.some((value) => !Number.isFinite(Math.fround(value))))
      throw new RangeError("Invalid animation inputs or matrix capacity");
    const address = (kernel as Kernel)(...values);
    output.set(new Float32Array(memory.buffer, address, 16));
  };
}

/** Load only the base Rust orbit kernel. The supplied URL must identify a trusted SDK asset. */
export async function loadOrbitTransform(url: URL, origin: string, signal?: AbortSignal) {
  const update = await loadKernel(url, origin, "update_transform", signal);
  return (seconds: number, yaw: number, pitch: number, output: Float32Array): void =>
    update([seconds, yaw, pitch], output);
}

/** Load the optional Rust baked keyframe interpolation kernel. */
export async function loadBakedOrbitTransform(url: URL, origin: string, signal?: AbortSignal) {
  const update = await loadKernel(url, origin, "interpolate", signal);
  return (left: BakedOrbit, right: BakedOrbit, fraction: number, yaw: number, pitch: number, output: Float32Array): void => {
    if (fraction < 0 || fraction > 1 || !Number.isFinite(fraction))
      throw new RangeError("Expected an interpolation fraction in [0, 1]");
    const y = Math.fround(left[0] + (right[0] - left[0]) * fraction);
    const x = Math.fround(left[1] + (right[1] - left[1]) * fraction);
    const lengthSq = Math.fround(y*y + x*x);
    if (!Number.isFinite(lengthSq) || lengthSq < 1e-12)
      throw new RangeError("Baked orbit samples must have a nonzero interpolated length");
    update([left[0], left[1], right[0], right[1], fraction, yaw, pitch], output);
  };
}
