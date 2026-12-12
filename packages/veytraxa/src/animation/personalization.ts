export type PreferenceAlgorithm =
  "frequency" | "markov" | "bandit" | "q-learning";
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
interface Entry {
  action: string;
  count: number;
  value: number;
}
type Rows = Map<string, Map<string, Entry>>;
const idPattern = /^[a-zA-Z0-9._|-]{1,64}$/;

export interface PreferenceOptions {
  readonly profile: string;
  readonly algorithm: PreferenceAlgorithm;
  readonly enabled?: boolean;
  readonly storage?: PreferenceStorage;
}

/** Bounded opt-in local learning. The application supplies the feasible action set on every decision. */
export function createAnimationPreferences(options: PreferenceOptions) {
  const { algorithm, profile, storage } = options;
  if (
    !idPattern.test(profile) ||
    !["frequency", "markov", "bandit", "q-learning"].includes(algorithm)
  )
    throw new Error("Invalid preference configuration");
  const key = `veytraxa-animation-preferences-v1:${algorithm}:${profile}`;
  let enabled = options.enabled === true;
  let rows: Rows = new Map();
  if (enabled) {
    try {
      const data = storage?.getItem(key);
      if (data && data.length <= 128 * 1024) {
        const decoded: unknown = JSON.parse(data);
        if (Array.isArray(decoded) && decoded.length <= 128) {
          const restored: Rows = new Map();
          for (const [state, entries] of decoded) {
            if (
              typeof state !== "string" ||
              !idPattern.test(state) ||
              restored.has(state) ||
              !Array.isArray(entries) ||
              entries.length > 24
            )
              throw new Error("Invalid state");
            const saved = new Map<string, Entry>();
            for (const e of entries as Entry[]) {
              if (
                typeof e.action !== "string" ||
                !idPattern.test(e.action) ||
                saved.has(e.action) ||
                !Number.isSafeInteger(e.count) ||
                e.count < 1 ||
                !Number.isFinite(e.value) ||
                Math.abs(e.value) > 20
              )
                throw new Error("Invalid action state");
              saved.set(e.action, {
                action: e.action,
                count: e.count,
                value: e.value,
              });
            }
            restored.set(state, saved);
          }
          rows = restored;
        }
      }
    } catch {
      rows = new Map();
    }
  }
  const stateKey = (state: string) =>
    algorithm === "frequency" ? "global" : state;
  function observe(
    state: string,
    action: string,
    reward: number,
    nextState: string,
    nextEligible: readonly string[],
  ) {
    if (!enabled) return;
    if (
      !idPattern.test(state) ||
      !idPattern.test(action) ||
      !idPattern.test(nextState) ||
      !Number.isFinite(reward)
    )
      return;
    reward = Math.max(-1, Math.min(1, reward));
    const id = stateKey(state);
    let actions = rows.get(id);
    if (!actions) {
      if (rows.size >= 128) return;
      actions = new Map();
      rows.set(id, actions);
    }
    const previous = actions.get(action);
    if (!previous && actions.size >= 24) return;
    const count = Math.min(1_000_000, (previous?.count ?? 0) + 1);
    const old = previous?.value ?? 0;
    let value;
    if (algorithm === "q-learning") {
      const next = rows.get(stateKey(nextState));
      let future = nextEligible.length ? -Infinity : 0;
      for (const candidate of nextEligible)
        future = Math.max(future, next?.get(candidate)?.value ?? 0);
      value = old + 0.18 * (reward + 0.85 * future - old);
    } else value = old + (reward - old) / count;
    actions.set(action, { action, count, value });
  }
  function reset() {
    rows.clear();
    try {
      storage?.removeItem(key);
    } catch {
      /* Persistence is optional. */
    }
  }
  return {
    /** The caller passes only admissible compiler-generated action IDs. */
    choose(
      state: string,
      eligible: readonly string[],
      explore = false,
    ): string | undefined {
      if (!enabled) return eligible[0];
      const actions = rows.get(stateKey(state));
      let n = 0;
      if (algorithm === "bandit" && explore && actions)
        for (const item of actions.values()) n += item.count;
      let best = eligible[0];
      let score = -Infinity;
      for (const action of eligible) {
        const item = actions?.get(action);
        let value = item?.value ?? 0;
        if (algorithm === "frequency" || algorithm === "markov")
          value = item?.count ?? 0;
        if (algorithm === "bandit" && explore)
          value += item
            ? Math.sqrt((2 * Math.log(n + 1)) / item.count)
            : Infinity;
        if (value > score) {
          best = action;
          score = value;
        }
      }
      return best;
    },
    observe,
    persist() {
      if (!enabled || !storage) return false;
      try {
        const data = JSON.stringify(
          [...rows].map(([state, actions]) => [state, [...actions.values()]]),
        );
        if (data.length > 128 * 1024) return false;
        storage.setItem(key, data);
        return true;
      } catch {
        return false;
      }
    },
    reset,
    optOut() {
      enabled = false;
      reset();
    },
    get enabled() {
      return enabled;
    },
  };
}
