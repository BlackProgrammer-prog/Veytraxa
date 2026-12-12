import { allocationBytes } from "./policy.js";
import type {
  Allocation,
  CandidateTrace,
  CostModel,
  Decision,
  Mode,
  Policy,
  PolicyEdge,
  Snapshot,
} from "./policy.js";

export interface PreparedTransition {
  /** Staged allocations include workspace and old/new overlap where applicable. */
  readonly allocations: readonly Allocation[];
  /** Swap synchronously from canonical state, after the coordinator's last revalidation. */
  commit(): void;
  /** Release staged resources. Also invoked on cancellation and failed commit. */
  dispose(): void;
}

export interface TransferAccounting {
  received(id: string, bytes: number): void;
  settled(id: string): void;
}

export interface TransitionPorts {
  readonly sessionTransferLedger?: boolean;
  readonly clock: { now(): number };
  readonly model: CostModel;
  snapshot(): Snapshot;
  choose?(
    mode: Mode,
    snapshot: Snapshot,
    model: CostModel,
    clock: { now(): number },
  ): Decision;
  resourceBytes(id: string): number;
  prepare(
    edge: PolicyEdge,
    signal: AbortSignal,
    transfers: TransferAccounting,
  ): Promise<PreparedTransition>;
  degraded(): void;
  record(event: TransitionEvent): void;
}

export type TransitionEvent = {
  atMs: number;
  kind:
    | "decision"
    | "admission"
    | "commit"
    | "rollback"
    | "transfer"
    | "degraded_unavailable";
  edges: readonly string[];
  bytes?: number;
  peakBytes?: number;
  reservedIds?: readonly string[];
  id?: string;
  detail?: string;
  explored?: number;
  mode?: Mode;
  energyMode?: "modeled" | "energy-unavailable";
  candidates?: readonly CandidateTrace[];
  truncated?: boolean;
  elapsedMs?: number;
  objective?: number;
  deltaEnergyJ?: number | null;
  readySeconds?: Readonly<Record<string, number>>;
};

export function createTransitionController(
  policy: Policy,
  ports: TransitionPorts,
) {
  let group:
    | { owner: AbortController; recovery: boolean; pendingBytes(): number }
    | undefined;
  let disposed = false;
  let retryAfter = -Infinity;
  const spent: { atMs: number; bytes: number }[] = [];
  let spentStart = 0;
  let usedBytes = 0;
  const commits = new Map<string, number>();
  const clock = ports.clock;

  const emit = (event: Omit<TransitionEvent, "atMs">) =>
    ports.record({ atMs: clock.now(), ...event });
  function snapshot() {
    const current = ports.snapshot();
    const cutoff = clock.now() - policy.config.horizonSeconds * 1000;
    let oldest = spent[spentStart];
    while (!ports.sessionTransferLedger && oldest && oldest.atMs <= cutoff) {
      usedBytes -= oldest.bytes;
      oldest = spent[++spentStart];
    }
    if (spentStart > 0 && spentStart * 2 >= spent.length) {
      spent.splice(0, spentStart);
      spentStart = 0;
    }
    const lastCommitMs = new Map(current.lastCommitMs);
    for (const [scene, at] of commits)
      lastCommitMs.set(
        scene,
        Math.max(at, lastCommitMs.get(scene) ?? -Infinity),
      );
    return {
      ...current,
      lastCommitMs,
      networkBytes: Math.max(0, current.networkBytes - usedBytes),
      networkExceeded: usedBytes > current.networkBytes,
    };
  }

  async function tick(mode: Mode = "X"): Promise<Decision | null> {
    if (disposed) return null;
    const before = snapshot();
    if (group) {
      if (
        !before.active ||
        !before.cpuAvailable ||
        (!group.recovery &&
          (!before.essentialReady || policy.unsafe(before, ports.model))) ||
        (group.pendingBytes() > 0 &&
          group.pendingBytes() + before.reservedBytes + before.criticalBytes >
            before.networkBytes)
      )
        group.owner.abort("Safety revalidation");
      return null;
    }
    if (clock.now() < retryAfter && !policy.unsafe(before, ports.model))
      return null;
    const decision = (ports.choose ?? policy.select)(
      mode,
      before,
      ports.model,
      clock,
    );
    const choice = decision.evaluation;
    emit({
      kind: "decision",
      edges: choice?.edgeIds ?? [],
      detail: decision.reason,
      explored: decision.explored,
      mode,
      energyMode: decision.energyUnavailable ? "energy-unavailable" : "modeled",
      candidates: decision.candidates,
      truncated: decision.truncated,
      elapsedMs: decision.elapsedMs,
      objective: choice?.objective ?? 0,
      deltaEnergyJ: choice?.deltaEnergyJ ?? null,
      readySeconds: Object.fromEntries(choice?.ready ?? []),
    });
    if (!choice) {
      if (decision.reason === "degraded_unavailable" && !decision.truncated) {
        ports.degraded();
        emit({ kind: "degraded_unavailable", edges: [] });
      }
      return decision;
    }

    // Synchronous compare-and-reserve. No I/O starts before the union passes again.
    const fresh = snapshot();
    const recovery =
      decision.reason === "recovery" && policy.unsafe(fresh, ports.model);
    const admission =
      decision.reason === "recovery" && !recovery
        ? null
        : policy.evaluate(choice.edgeIds, fresh, ports.model, recovery);
    if (!admission) {
      emit({
        kind: "rollback",
        edges: choice.edgeIds,
        detail: "admission changed",
      });
      return decision;
    }
    const holds = new Map(
      admission.missingIds.map((id) => [id, ports.resourceBytes(id)]),
    );
    let remaining = 0;
    for (const bytes of holds.values()) remaining += bytes;
    if (remaining !== admission.newBytes)
      throw new Error("Resource cost and admission ledger disagree");
    function settle(id: string) {
      remaining -= holds.get(id) ?? 0;
      holds.delete(id);
    }
    const owner = new AbortController();
    const activeGroup = { owner, recovery, pendingBytes: () => remaining };
    group = activeGroup;
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(10000)]);
    emit({
      kind: "admission",
      edges: choice.edgeIds,
      bytes: remaining,
      peakBytes: admission.peakBytes,
      ...(ports.sessionTransferLedger
        ? { reservedIds: admission.missingIds }
        : {}),
    });
    let staged: PreparedTransition | undefined;
    const pending = new Set(admission.ready.keys());
    const transfer: TransferAccounting = {
      received(id, bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) return;
        if (!ports.sessionTransferLedger)
          spent.push({ atMs: clock.now(), bytes });
        usedBytes += bytes;
        const left = holds.get(id);
        if (left !== undefined) {
          const fulfilled = Math.min(left, bytes);
          holds.set(id, left - fulfilled);
          remaining -= fulfilled;
        }
        emit({ kind: "transfer", edges: choice.edgeIds, id, bytes });
        if (group !== activeGroup || signal.aborted) return;
        const live = snapshot();
        if (
          !live.active ||
          !live.cpuAvailable ||
          live.networkExceeded ||
          (!live.essentialReady && !recovery) ||
          remaining + live.reservedBytes + live.criticalBytes >
            live.networkBytes
        )
          owner.abort("Transfer budget or critical gate changed");
      },
      settled: settle,
    };

    function drop(id: string, reason: string) {
      pending.delete(id);
      const needed = new Set<string>();
      for (const edgeId of pending)
        for (const resource of policy.dependencies(edgeId))
          needed.add(resource);
      for (const resource of holds.keys())
        if (!needed.has(resource)) settle(resource);
      emit({ kind: "rollback", edges: [id], detail: reason });
    }

    try {
      // The group reserves a union, but each usable member can activate as soon as its own staging finishes.
      for (const id of pending) {
        signal.throwIfAborted();
        const edge = policy.edges.get(id);
        if (!edge) throw new Error("Missing admitted edge");
        const beforePrepare = snapshot();
        if (
          !beforePrepare.active ||
          !beforePrepare.cpuAvailable ||
          (!beforePrepare.essentialReady && !recovery) ||
          remaining +
            beforePrepare.reservedBytes +
            beforePrepare.criticalBytes >
            beforePrepare.networkBytes
        ) {
          owner.abort("Gate or transfer budget changed before staging");
          signal.throwIfAborted();
        }
        if (!policy.validEdge(edge, beforePrepare, recovery)) {
          drop(id, "Scene no longer eligible before staging");
          continue;
        }
        if (
          !policy.evaluate(
            recovery ? [...pending] : [id],
            beforePrepare,
            ports.model,
            recovery,
          )
        ) {
          drop(id, "Scene no longer fits before staging");
          continue;
        }
        staged = await ports.prepare(edge, signal, transfer);
        signal.throwIfAborted();
        const now = snapshot();
        const allocations = ports.model.state(now.configuration).allocations;
        if (
          !allocations ||
          !policy.evaluate(
            recovery ? [...pending] : [id],
            now,
            ports.model,
            recovery,
          ) ||
          allocationBytes([...allocations, ...staged.allocations]) >
            Math.max(
              now.memoryBytes,
              recovery ? allocationBytes(allocations) : 0,
            )
        ) {
          const discarded = staged;
          staged = undefined;
          discarded.dispose();
          drop(id, "Scene no longer fits before commit");
          continue;
        }
        staged.commit();
        staged = undefined;
        pending.delete(id);
        commits.set(edge.sceneId, clock.now());
        emit({ kind: "commit", edges: [id] });
      }
    } catch (error) {
      if (!owner.signal.aborted)
        retryAfter = clock.now() + policy.config.cooldownMs;
      emit({ kind: "rollback", edges: [...pending], detail: String(error) });
    } finally {
      owner.abort();
      holds.clear();
      remaining = 0;
      try {
        staged?.dispose();
      } finally {
        group = undefined;
      }
    }
    return decision;
  }

  return {
    tick,
    dispose() {
      disposed = true;
      group?.owner.abort("Disposed");
    },
    cancel() {
      group?.owner.abort("Cancelled");
    },
    pendingBytes() {
      return group?.pendingBytes() ?? 0;
    },
  };
}

export function createEwma(alpha: number) {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1)
    throw new RangeError("EWMA alpha must be in (0, 1]");
  let value: number | null = null;
  return {
    observe(sample: number) {
      if (Number.isFinite(sample) && sample > 0)
        value = value === null ? sample : alpha * sample + (1 - alpha) * value;
    },
    snapshot() {
      return value;
    },
  };
}
