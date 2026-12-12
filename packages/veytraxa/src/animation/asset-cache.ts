export interface AnimationAssetCache {
  match(url: URL): Promise<Response | undefined>;
  store(
    url: URL,
    bytes: Uint8Array<ArrayBuffer>,
    persist: boolean,
  ): Promise<void>;
  evict(url: URL): Promise<void>;
}

export interface AnimationCacheOptions {
  readonly memoryBytes: number;
  readonly persistentBytes?: number;
  readonly namespace?: string;
}

/** Bounded L1 LRU with an optional cross-session Cache Storage tier for public immutable assets. */
export function createAnimationAssetCache(options: AnimationCacheOptions) {
  const { memoryBytes, persistentBytes = 0, namespace = "default" } = options;
  if (
    ![memoryBytes, persistentBytes].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !/^[a-z0-9-]{1,40}$/.test(namespace)
  )
    throw new RangeError("Invalid animation cache configuration");
  const name = `veytraxa-animation-v1-${namespace}-p${persistentBytes}`;
  const memory = new Map<string, Uint8Array<ArrayBuffer>>();
  let used = 0;
  let memoryHits = 0;
  let persistentHits = 0;
  function remove(key: string) {
    const bytes = memory.get(key);
    if (bytes) {
      used -= bytes.byteLength;
      memory.delete(key);
    }
  }
  async function disk() {
    return persistentBytes && globalThis.caches && globalThis.navigator?.locks
      ? globalThis.caches.open(name)
      : undefined;
  }
  function remember(key: string, bytes: Uint8Array<ArrayBuffer>) {
    if (bytes.byteLength > memoryBytes) return;
    remove(key);
    while (used + bytes.byteLength > memoryBytes) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      remove(oldest);
    }
    memory.set(key, bytes.slice());
    used += bytes.byteLength;
  }
  return {
    async match(url: URL) {
      const current = memory.get(url.href);
      if (current) {
        memory.delete(url.href);
        memory.set(url.href, current);
        memoryHits++;
        return new Response(current);
      }
      try {
        const cache = await disk();
        const response = await cache?.match(url);
        if (response) persistentHits++;
        return response;
      } catch {
        return undefined;
      }
    },
    async evict(url: URL) {
      remove(url.href);
      try {
        const cache = await disk();
        if (cache) await navigator.locks.request(name, () => cache.delete(url));
      } catch {
        /* Optional storage may be unavailable or revoked. */
      }
    },
    async store(url: URL, bytes: Uint8Array<ArrayBuffer>, persist: boolean) {
      remember(url.href, bytes);
      if (!persist || bytes.byteLength > persistentBytes) return;
      try {
        const cache = await disk();
        if (!cache) return;
        await navigator.locks.request(name, async () => {
          if (await cache.match(url)) return;
          const entries = [];
          let spent = 0;
          for (const key of await cache.keys()) {
            const response = await cache.match(key);
            const size = Number(response?.headers.get("Content-Length"));
            if (!Number.isSafeInteger(size) || size <= 0) {
              await cache.delete(key);
              continue;
            }
            entries.push([key, size] as const);
            spent += size;
          }
          for (const [key, size] of entries) {
            if (spent + bytes.byteLength <= persistentBytes) break;
            await cache.delete(key);
            spent -= size;
          }
          await cache.put(
            url,
            new Response(bytes, {
              headers: { "Content-Length": String(bytes.byteLength) },
            }),
          );
        });
      } catch {
        /* The underlying fetch remains usable after cache failure. */
      }
    },
    stats() {
      return { memoryBytes: used, memoryHits, persistentHits };
    },
  } satisfies AnimationAssetCache & {
    stats(): {
      memoryBytes: number;
      memoryHits: number;
      persistentHits: number;
    };
  };
}
