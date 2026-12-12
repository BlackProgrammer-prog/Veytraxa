/** Frozen, explicit inputs for the one-horizon PARS-X model. */
export interface ResourceCost {
  id: string;
  dependsOn: readonly string[];
  bytes: number;
  prepareSeconds: number;
  setupJ: number | null;
}

export interface PolicyVariant {
  id: string;
  quality: number;
  capabilities: readonly string[];
  requiresFeatures: readonly string[];
  resourceIds: readonly string[];
}

export interface PolicyScene {
  id: string;
  priority: number;
  minimumCapabilities: readonly string[];
  targetQuality: number;
  variants: readonly PolicyVariant[];
}

export interface PolicyEdge {
  id: string;
  sceneId: string;
  from: string;
  to: string;
  extraResourceIds: readonly string[];
}

export interface Allocation {
  id: string;
  bytes: number;
}

export type Configuration = ReadonlyMap<string, string>;

export interface CostModel {
  /** Estimates of the whole composition. Power is null when its model is unavailable. */
  state(configuration: Configuration): {
    frameMs: number | null;
    watts: number | null;
    allocations: readonly Allocation[] | null;
  };
  edge(edge: PolicyEdge): {
    prepareSeconds: number;
    activationSeconds: number;
    switchSeconds: number;
    setupJ: number | null;
    staged: readonly Allocation[];
  };
}

export interface Snapshot {
  configuration: Configuration;
  eligible: ReadonlySet<string>;
  /** Optional, author-supplied remaining activity in seconds. */
  activitySeconds?: ReadonlyMap<string, number>;
  allowedEdges?: ReadonlySet<string>;
  features: ReadonlySet<string>;
  cache: ReadonlySet<string>;
  /** Time remaining until the in-flight dependency is usable, relative to this snapshot. */
  inflight: ReadonlyMap<string, number>;
  essentialReady: boolean;
  cpuAvailable: boolean;
  active: boolean;
  reservedBytes: number;
  criticalBytes: number;
  throughput: number;
  frameLimitMs: number;
  memoryBytes: number;
  networkBytes: number;
  energyBudgetJ: number | null;
  battery: { level: number; charging: boolean } | null;
  observedFrameMs: number | null;
  goodWindows: number;
  badWindows: number;
  lastCommitMs: ReadonlyMap<string, number>;
}

export interface PolicyConfig {
  horizonSeconds: number;
  experimental?: "instant-utility" | "independent-cost";
  selectorBudgetMs: number;
  onlineCandidateCap: number;
  offlineGroupCap: number;
  groupSizeCap: number;
  candidateCapPerScene: number;
  maxResourceCount: number;
  oracleMaxConfigurations: number;
  enableOnlineExpansion: boolean;
  cooldownMs: number;
  goodWindowsForUpgrade: number;
  badWindowsForDowngrade: number;
  epsilon: number;
  tieEpsilon: number;
  theta: number;
  reference: {
    readySeconds: number;
    energyJ: number;
    frameMs: number;
    memoryBytes: number;
    switchSeconds: number;
    bytes: number;
  };
  weights: {
    alpha: number;
    betaBase: number;
    batterySensitivity: number;
    gammaSwitch: number;
  };
  legacyB6: {
    theta: number;
    epsilon: number;
    rho: number;
    weights: {
      alpha: number;
      betaBase: number;
      batterySensitivity: number;
      betaUnknown: number;
      gammaBase: number;
      frameSensitivity: number;
      delta: number;
      lambda: number;
    };
  };
}

export interface PolicyInput {
  resources: readonly ResourceCost[];
  scenes: readonly PolicyScene[];
  edges: readonly PolicyEdge[];
  groups: readonly (readonly string[])[];
}

export type Mode = "X" | "B6" | "B7";

export interface Evaluation {
  edgeIds: readonly string[];
  ready: ReadonlyMap<string, number>;
  missingIds: readonly string[];
  dependencies: readonly string[];
  newBytes: number;
  peakBytes: number;
  frameIncreaseMs: number;
  memoryIncreaseBytes: number;
  switchSeconds: number;
  qualityGain: number;
  utility: number;
  deltaEnergyJ: number | null;
  totalEnergyJ: number | null;
  objective: number;
}

export interface CandidateTrace {
  edgeIds: readonly string[];
  status:
    | "infeasible"
    | "deadline"
    | "hysteresis"
    | "threshold"
    | "eligible"
    | "dominated";
  newBytes?: number;
  objective?: number;
  deltaEnergyJ?: number | null;
  readySeconds?: Readonly<Record<string, number>>;
}

export interface SelectionControl {
  readonly budgetMs?: number;
  readonly signal?: AbortSignal;
}

export interface Decision {
  mode: Mode;
  evaluation: Evaluation | null;
  reason:
    | "selected"
    | "recovery"
    | "degraded_unavailable"
    | "gated"
    | "hysteresis"
    | "stay";
  explored: number;
  candidates: readonly CandidateTrace[];
  truncated: boolean;
  elapsedMs: number;
  energyUnavailable: boolean;
}

export const lexical = (a: string, b: string) => (a < b ? -1 : Number(a > b));
const nonnegative = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;
const unit = (n: number) => nonnegative(n) && n <= 1;
const inLimit = (actual: number | null, limit: number) =>
  nonnegative(actual) && actual <= limit;

export function allocationBytes(allocations: readonly Allocation[]): number {
  const unique = new Map<string, number>();
  let total = 0;
  for (const { id, bytes } of allocations) {
    if (!nonnegative(bytes)) return Infinity;
    const existing = unique.get(id);
    if (existing === undefined) {
      unique.set(id, bytes);
      total += bytes;
    } else if (existing !== bytes) return Infinity;
  }
  return total;
}

export function breakEvenSeconds(
  ready: number,
  setupJ: number,
  oldW: number,
  newW: number,
) {
  return oldW > newW && nonnegative(setupJ)
    ? ready + setupJ / (oldW - newW)
    : null;
}

function index<T extends { id: string }>(items: readonly T[], label: string) {
  const indexed = new Map<string, T>();
  for (const item of items) {
    if (indexed.has(item.id)) throw new Error(`Duplicate ${label}: ${item.id}`);
    indexed.set(item.id, item);
  }
  return indexed;
}

function resolveClosure(
  resources: ReadonlyMap<string, ResourceCost>,
  roots: readonly string[],
): string[] {
  const closure = new Set<string>();
  const visiting = new Set<string>();
  const stack: { id: string; exit: boolean }[] = [];
  for (const id of [...roots].sort(lexical).reverse())
    stack.push({ id, exit: false });
  while (stack.length) {
    const current = stack.pop();
    if (!current) break;
    const { id, exit } = current;
    if (exit) {
      visiting.delete(id);
      closure.add(id);
      continue;
    }
    if (closure.has(id)) continue;
    if (visiting.has(id)) throw new Error("Resource dependency cycle");
    const resource = resources.get(id);
    if (!resource) throw new Error(`Missing resource: ${id}`);
    visiting.add(id);
    stack.push({ id, exit: true });
    for (const dep of [...resource.dependsOn].sort(lexical).reverse())
      stack.push({ id: dep, exit: false });
  }
  return [...closure];
}

function compareIds(a: readonly string[], b: readonly string[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = lexical(a[i] ?? "", b[i] ?? "");
    if (order) return order;
  }
  return a.length - b.length;
}

export function compareEvaluations(
  a: Evaluation,
  b: Evaluation,
  epsilon: number,
): number {
  const delta = b.objective - a.objective;
  return Math.abs(delta) > epsilon
    ? delta
    : a.newBytes - b.newBytes || compareIds(a.edgeIds, b.edgeIds);
}

export function createPolicy(input: PolicyInput, config: PolicyConfig) {
  if (
    !Object.values(config.reference).every((n) => nonnegative(n) && n > 0) ||
    ![config.horizonSeconds, config.epsilon, config.legacyB6.epsilon].every(
      (n) => nonnegative(n) && n > 0,
    ) ||
    ![
      config.selectorBudgetMs,
      config.tieEpsilon,
      config.theta,
      config.legacyB6.theta,
      config.legacyB6.rho,
      config.cooldownMs,
      ...Object.values(config.weights),
      ...Object.values(config.legacyB6.weights),
    ].every(nonnegative) ||
    ![
      config.onlineCandidateCap,
      config.offlineGroupCap,
      config.groupSizeCap,
      config.candidateCapPerScene,
      config.maxResourceCount,
      config.oracleMaxConfigurations,
    ].every((n) => Number.isSafeInteger(n) && n > 0) ||
    input.resources.length > config.maxResourceCount ||
    input.scenes.length > config.maxResourceCount ||
    input.groups.length > config.offlineGroupCap
  )
    throw new Error("Invalid policy config or manifest bounds");
  const resources = index(input.resources, "resource");
  const scenes = index(input.scenes, "scene");
  const edges = index(input.edges, "edge");
  const variants = new Map<string, Map<string, PolicyVariant>>();
  const closures = new Map<string, string[]>();
  const edgeCounts = new Map<string, number>();
  for (const resource of resources.values()) {
    if (
      !nonnegative(resource.bytes) ||
      !nonnegative(resource.prepareSeconds) ||
      (resource.setupJ !== null && !nonnegative(resource.setupJ))
    )
      throw new Error("Invalid resource cost");
  }
  resolveClosure(resources, [...resources.keys()]);
  for (const scene of scenes.values()) {
    if (
      !unit(scene.priority) ||
      !unit(scene.targetQuality) ||
      scene.variants.length > config.candidateCapPerScene
    )
      throw new Error(`Invalid scene metadata: ${scene.id}`);
    const byId = index(scene.variants, "variant");
    for (const variant of byId.values()) {
      if (
        !unit(variant.quality) ||
        variant.resourceIds.some((id) => !resources.has(id))
      )
        throw new Error("Invalid variant metadata");
    }
    variants.set(scene.id, byId);
  }
  const weight = Math.max(
    config.epsilon,
    [...scenes.values()].reduce((sum, scene) => sum + scene.priority, 0),
  );

  const gains = new Map<string, number>();
  for (const edge of edges.values()) {
    const byId = variants.get(edge.sceneId);
    const target = byId?.get(edge.to);
    const source = byId?.get(edge.from);
    const scene = scenes.get(edge.sceneId);
    if (!scene || !source || !target || edge.from === edge.to)
      throw new Error(`Invalid edge: ${edge.id}`);
    gains.set(
      edge.id,
      (scene.priority / weight) *
        (Math.min(target.quality, scene.targetQuality) -
          Math.min(source.quality, scene.targetQuality)),
    );
    const count = (edgeCounts.get(edge.sceneId) ?? 0) + 1;
    if (count > config.candidateCapPerScene)
      throw new Error("Scene edge cap exceeded");
    edgeCounts.set(edge.sceneId, count);
    closures.set(
      edge.id,
      resolveClosure(resources, [
        ...target.resourceIds,
        ...edge.extraResourceIds,
      ]),
    );
  }
  const singles = [...edges.keys()].sort(lexical).map((id) => [id]);
  const groups = input.groups
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort(lexical));
  for (const group of groups) {
    if (
      group.length > config.groupSizeCap ||
      new Set(group.map((id) => edges.get(id)?.sceneId)).size !==
        group.length ||
      group.some((id) => !edges.has(id))
    )
      throw new Error("Invalid candidate group");
  }
  groups.sort(compareIds);
  const jointCandidates = [...groups, ...singles];
  // Visual gain at zero readiness is an upper bound when the signed energy term is inactive.
  const visualCandidates = jointCandidates
    .map((ids) => ({
      ids,
      upper: ids.reduce((sum, id) => sum + Math.max(0, gains.get(id) ?? 0), 0),
    }))
    .sort((a, b) => b.upper - a.upper || compareIds(a.ids, b.ids));
  function validEdge(edge: PolicyEdge, snapshot: Snapshot, recovery: boolean) {
    const scene = scenes.get(edge.sceneId);
    const target = variants.get(edge.sceneId)?.get(edge.to);
    return (
      scene &&
      target &&
      snapshot.configuration.get(edge.sceneId) === edge.from &&
      (snapshot.eligible.has(edge.sceneId) || recovery) &&
      (snapshot.allowedEdges?.has(edge.id) ?? true) &&
      scene.minimumCapabilities.every((cap) =>
        target.capabilities.includes(cap),
      ) &&
      target.requiresFeatures.every((feature) => snapshot.features.has(feature))
    );
  }

  function unsafe(snapshot: Snapshot, model: CostModel) {
    const state = model.state(snapshot.configuration);
    return (
      (state.frameMs !== null &&
        !inLimit(state.frameMs, snapshot.frameLimitMs)) ||
      (state.allocations !== null &&
        allocationBytes(state.allocations) > snapshot.memoryBytes) ||
      (snapshot.energyBudgetJ !== null &&
        nonnegative(state.watts) &&
        state.watts * config.horizonSeconds > snapshot.energyBudgetJ)
    );
  }

  function evaluateCandidate(
    ids: readonly string[],
    snapshot: Snapshot,
    model: CostModel,
    recovery = false,
    expired: () => boolean = () => false,
    maxActions = config.groupSizeCap,
    acceptVisualObjective?: (objective: number) => boolean,
  ): Evaluation | null {
    if (
      !snapshot.active ||
      !snapshot.cpuAvailable ||
      (!snapshot.essentialReady && !recovery) ||
      ids.length === 0 ||
      ids.length > maxActions ||
      ![
        snapshot.throughput,
        snapshot.reservedBytes,
        snapshot.criticalBytes,
        snapshot.frameLimitMs,
        snapshot.memoryBytes,
        snapshot.networkBytes,
      ].every(nonnegative) ||
      (snapshot.energyBudgetJ !== null && !nonnegative(snapshot.energyBudgetJ))
    )
      return null;

    const edgeIds = [...ids].sort(lexical);
    const selected = new Set<string>();
    const timeline: {
      edge: PolicyEdge;
      ready: number;
      staged: readonly Allocation[];
    }[] = [];
    const arrivals = new Map<string, number>();
    const missingIds: string[] = [];
    let newBytes = 0;
    let transferCursor = 0;
    let setupJ: number | null = 0;
    let switchSeconds = 0;
    let qualityGain = 0;
    let utility = 0;
    const h = config.horizonSeconds;
    for (const id of edgeIds) {
      if (expired()) return null;
      const edge = edges.get(id);
      const closure = closures.get(id);
      if (
        !edge ||
        !closure ||
        selected.has(edge.sceneId) ||
        !validEdge(edge, snapshot, recovery)
      )
        return null;
      selected.add(edge.sceneId);
      const scene = scenes.get(edge.sceneId);
      const from = variants.get(edge.sceneId)?.get(edge.from);
      const gain = gains.get(id);
      if (!scene || !from || gain === undefined) return null;
      if (
        !recovery &&
        scene.priority === 0 &&
        (from.resourceIds.length === 0 ||
          closure.some(
            (resource) =>
              !snapshot.cache.has(resource) && !snapshot.inflight.has(resource),
          ))
      )
        return null;
      const edgeCost = model.edge(edge);
      if (
        ![
          edgeCost.prepareSeconds,
          edgeCost.activationSeconds,
          edgeCost.switchSeconds,
        ].every(nonnegative) ||
        (edgeCost.setupJ !== null && !nonnegative(edgeCost.setupJ))
      )
        return null;
      let ready = transferCursor;
      for (const key of closure) {
        if (expired()) return null;
        let arrival = arrivals.get(key);
        if (arrival === undefined) {
          const resource = resources.get(key);
          if (!resource) return null;
          if (snapshot.cache.has(key)) {
            arrival = 0;
          } else if (snapshot.inflight.has(key)) {
            arrival = snapshot.inflight.get(key);
            if (!nonnegative(arrival)) return null;
          } else {
            if (resource.bytes > 0 && snapshot.throughput === 0) return null;
            const dependencyReady = Math.max(
              0,
              ...resource.dependsOn.map((dep) => arrivals.get(dep) ?? 0),
            );
            transferCursor =
              Math.max(transferCursor, dependencyReady) +
              (resource.bytes ? resource.bytes / snapshot.throughput : 0);
            arrival = transferCursor + resource.prepareSeconds;
            setupJ =
              setupJ !== null && resource.setupJ !== null
                ? setupJ + resource.setupJ
                : null;
            newBytes += resource.bytes;
            missingIds.push(key);
          }
          arrivals.set(key, arrival);
        }
        ready = Math.max(ready, arrival);
      }
      ready += edgeCost.prepareSeconds + edgeCost.activationSeconds;
      transferCursor = ready;
      timeline.push({ edge, ready, staged: edgeCost.staged });
      switchSeconds += edgeCost.switchSeconds;
      setupJ =
        setupJ !== null && edgeCost.setupJ !== null
          ? setupJ + edgeCost.setupJ
          : null;
      qualityGain += gain;
      if (snapshot.eligible.has(scene.id))
        utility +=
          gain *
          Math.max(
            0,
            (Math.min(h, snapshot.activitySeconds?.get(scene.id) ?? h) -
              ready) /
              h,
          );
    }

    if (!snapshot.essentialReady && newBytes > 0) return null;
    if (
      newBytes + snapshot.reservedBytes + snapshot.criticalBytes >
      snapshot.networkBytes
    )
      return null;

    const deliveryValue =
      utility - (config.weights.alpha * newBytes) / config.reference.bytes;
    const switchCost =
      (config.weights.gammaSwitch * switchSeconds) /
      config.reference.switchSeconds;
    const visualObjective = deliveryValue - switchCost;
    if (acceptVisualObjective && !acceptVisualObjective(visualObjective))
      return null;

    const current = model.state(snapshot.configuration);
    if (current.allocations === null || !nonnegative(current.frameMs))
      return null;
    const currentBytes = allocationBytes(current.allocations);
    let peakBytes = currentBytes;
    let activeAllocations = current.allocations;

    let energy: number | null = setupJ;
    let t = 0;
    let watts = current.watts;
    let lastFrame = current.frameMs;
    let lastBytes = currentBytes;
    let worstFrame = current.frameMs;
    const next = new Map(snapshot.configuration);
    for (const { edge, ready, staged } of timeline) {
      if (expired()) return null;
      peakBytes = Math.max(
        peakBytes,
        allocationBytes([...activeAllocations, ...staged]),
      );
      const end = Math.min(ready, h);
      energy =
        energy !== null && nonnegative(watts)
          ? energy + watts * (end - t)
          : null;
      t = end;
      next.set(edge.sceneId, edge.to);
      const state = model.state(next);
      if (state.allocations === null || !nonnegative(state.frameMs))
        return null;
      const bytes = allocationBytes(state.allocations);
      activeAllocations = state.allocations;
      peakBytes = Math.max(peakBytes, bytes);
      if (
        peakBytes > snapshot.memoryBytes &&
        (!recovery || peakBytes > currentBytes || !nonnegative(peakBytes))
      )
        return null;
      if (
        (state.frameMs > snapshot.frameLimitMs &&
          (!recovery || state.frameMs > lastFrame)) ||
        (bytes > snapshot.memoryBytes && (!recovery || bytes > lastBytes))
      )
        return null;
      watts = state.watts;
      lastFrame = state.frameMs;
      lastBytes = bytes;
      worstFrame = Math.max(worstFrame, state.frameMs);
    }
    if (lastFrame > snapshot.frameLimitMs || lastBytes > snapshot.memoryBytes)
      return null;
    energy =
      energy !== null && nonnegative(watts) ? energy + watts * (h - t) : null;
    if (
      snapshot.energyBudgetJ !== null &&
      !inLimit(energy, snapshot.energyBudgetJ)
    )
      return null;
    const deltaEnergyJ =
      energy !== null && nonnegative(current.watts)
        ? energy - current.watts * h
        : null;
    const beta =
      config.weights.betaBase *
      (snapshot.battery &&
      !snapshot.battery.charging &&
      unit(snapshot.battery.level)
        ? 1 + config.weights.batterySensitivity * (1 - snapshot.battery.level)
        : 1);
    const objective =
      deliveryValue -
      (deltaEnergyJ === null
        ? 0
        : (beta * deltaEnergyJ) / config.reference.energyJ) -
      switchCost;
    if (!Number.isFinite(objective) || expired()) return null;
    return {
      edgeIds,
      ready: new Map(timeline.map(({ edge, ready }) => [edge.id, ready])),
      missingIds,
      dependencies: [...arrivals.keys()],
      newBytes,
      peakBytes,
      frameIncreaseMs: Math.max(0, worstFrame - current.frameMs),
      memoryIncreaseBytes: Math.max(0, peakBytes - currentBytes),
      switchSeconds,
      qualityGain,
      utility,
      deltaEnergyJ,
      totalEnergyJ: energy,
      objective,
    };
  }

  function evaluate(
    ids: readonly string[],
    snapshot: Snapshot,
    model: CostModel,
    recovery = false,
    expired?: () => boolean,
    maxActions?: number,
  ) {
    return evaluateCandidate(
      ids,
      snapshot,
      model,
      recovery,
      expired,
      maxActions,
    );
  }

  function legacyScore(result: Evaluation, snapshot: Snapshot) {
    const {
      reference,
      legacyB6: { weights: w, rho, epsilon, theta },
    } = config;
    const beta =
      snapshot.battery && unit(snapshot.battery.level)
        ? w.betaBase *
          (snapshot.battery.charging
            ? 1
            : 1 + w.batterySensitivity * (1 - snapshot.battery.level))
        : w.betaUnknown;
    const gamma =
      w.gammaBase *
      (1 +
        w.frameSensitivity *
          Math.min(
            1.5,
            (snapshot.observedFrameMs ?? 0) /
              Math.max(config.epsilon, snapshot.frameLimitMs),
          ));
    const cost =
      (w.alpha * Math.max(...result.ready.values())) / reference.readySeconds +
      (beta * Math.max(0, result.deltaEnergyJ ?? 0)) / reference.energyJ +
      (gamma * result.frameIncreaseMs) / reference.frameMs +
      (w.delta * result.memoryIncreaseBytes) / reference.memoryBytes +
      (w.lambda * result.switchSeconds) / reference.switchSeconds;
    return result.qualityGain > 0 && result.qualityGain - rho * cost > theta
      ? result.qualityGain / (cost + epsilon)
      : null;
  }

  function select(
    mode: Mode,
    snapshot: Snapshot,
    model: CostModel,
    clock: { now(): number },
    control?: SelectionControl,
  ): Decision {
    const requested = control?.budgetMs ?? config.selectorBudgetMs;
    if (!nonnegative(requested))
      throw new RangeError("Invalid selection budget");
    const start = clock.now();
    const deadline = start + Math.min(requested, config.selectorBudgetMs);
    const expired = () =>
      Boolean(control?.signal?.aborted) || clock.now() >= deadline;
    if (control?.signal?.aborted || requested === 0)
      return {
        mode,
        evaluation: null,
        reason: "stay",
        explored: 0,
        candidates: [],
        truncated: true,
        elapsedMs: 0,
        energyUnavailable: true,
      };
    const current = model.state(snapshot.configuration);
    const edgeCosts = new Map<string, ReturnType<CostModel["edge"]>>();
    const costs: CostModel = {
      state: (configuration) =>
        configuration === snapshot.configuration
          ? current
          : model.state(configuration),
      edge(edge) {
        const previous = edgeCosts.get(edge.id);
        if (previous !== undefined) return previous;
        const cost = model.edge(edge);
        edgeCosts.set(edge.id, cost);
        return cost;
      },
    };
    const recovery = unsafe(snapshot, costs);
    const visualOnlyObjective =
      !recovery && (current.watts === null || config.weights.betaBase === 0);
    const visualSearch = mode === "X" && visualOnlyObjective;
    const earlyCutoff =
      (mode === "X" || mode === "B7") &&
      visualOnlyObjective &&
      config.experimental === undefined;
    let explored = 0;
    const candidates: CandidateTrace[] = [];
    let truncated = false;
    let best: Evaluation | null = null;
    let bestRank = 0;
    let unknownEnergyCandidate = false;
    const complete = (reason: Decision["reason"]): Decision => ({
      mode,
      evaluation: best,
      reason,
      explored,
      candidates,
      truncated,
      elapsedMs: Math.max(0, clock.now() - start),
      energyUnavailable: best
        ? best.deltaEnergyJ === null
        : unknownEnergyCandidate || !nonnegative(current.watts),
    });
    if (
      !snapshot.active ||
      !snapshot.cpuAvailable ||
      (!snapshot.essentialReady && !recovery)
    )
      return complete("gated");
    if (
      !recovery &&
      snapshot.goodWindows < config.goodWindowsForUpgrade &&
      snapshot.badWindows < config.badWindowsForDowngrade
    )
      return complete("hysteresis");
    const eligibleEdges = new Map<string, boolean>();
    const seen = new Set<string>();
    function consider(ids: string[]) {
      if (expired()) {
        truncated = true;
        return false;
      }
      for (const id of ids) {
        let eligible = eligibleEdges.get(id);
        if (eligible === undefined) {
          const edge = edges.get(id);
          eligible = Boolean(
            edge &&
            validEdge(edge, snapshot, recovery) &&
            (recovery ||
              start - (snapshot.lastCommitMs.get(edge.sceneId) ?? -Infinity) >=
                config.cooldownMs),
          );
          eligibleEdges.set(id, eligible);
        }
        if (!eligible) return true;
      }
      const key = JSON.stringify(ids);
      if (seen.has(key)) return true;
      if (explored >= config.onlineCandidateCap) {
        truncated = true;
        return false;
      }
      seen.add(key);
      explored++;
      let dominated = false;
      let result = evaluateCandidate(
        ids,
        snapshot,
        costs,
        recovery,
        expired,
        undefined,
        earlyCutoff
          ? (value) => {
              dominated =
                value <= config.theta || value < bestRank - config.tieEpsilon;
              return !dominated;
            }
          : undefined,
      );
      if (result && !recovery && config.experimental === "instant-utility") {
        result = {
          ...result,
          objective: result.objective + result.qualityGain - result.utility,
          utility: result.qualityGain,
        };
      }
      if (
        result &&
        !recovery &&
        config.experimental === "independent-cost" &&
        ids.length > 1
      ) {
        const estimates = ids.map((id) =>
          evaluate([id], snapshot, costs, false, expired),
        );
        if (estimates.every((item) => item !== null)) {
          const bytes = estimates.reduce(
            (total, item) => total + item.newBytes,
            0,
          );
          const utility = estimates.reduce(
            (total, item) => total + item.utility,
            0,
          );
          const delta = estimates.every((item) => item.deltaEnergyJ !== null)
            ? estimates.reduce(
                (total, item) => total + (item.deltaEnergyJ ?? 0),
                0,
              )
            : null;
          const beta =
            config.weights.betaBase *
            (snapshot.battery &&
            !snapshot.battery.charging &&
            unit(snapshot.battery.level)
              ? 1 +
                config.weights.batterySensitivity * (1 - snapshot.battery.level)
              : 1);
          result =
            bytes + snapshot.reservedBytes + snapshot.criticalBytes >
            snapshot.networkBytes
              ? null
              : {
                  ...result,
                  utility,
                  deltaEnergyJ: delta,
                  ready: new Map(estimates.flatMap((item) => [...item.ready])),
                  objective:
                    utility -
                    (config.weights.alpha * bytes) / config.reference.bytes -
                    (delta === null
                      ? 0
                      : (beta * delta) / config.reference.energyJ) -
                    (config.weights.gammaSwitch * result.switchSeconds) /
                      config.reference.switchSeconds,
                };
        } else result = null;
      }
      if (expired()) {
        truncated = true;
        candidates.push({ edgeIds: ids, status: "deadline" });
        return false;
      }
      if (!result) {
        candidates.push({
          edgeIds: ids,
          status: dominated ? "dominated" : "infeasible",
        });
        return !truncated;
      }
      const trace = {
        edgeIds: result.edgeIds,
        newBytes: result.newBytes,
        objective: result.objective,
        deltaEnergyJ: result.deltaEnergyJ,
        readySeconds: Object.fromEntries(result.ready),
      };
      if (result.deltaEnergyJ === null) unknownEnergyCandidate = true;
      if (!recovery) {
        const downgrade = result.qualityGain < -config.tieEpsilon;
        const eligible = downgrade
          ? snapshot.badWindows >= config.badWindowsForDowngrade
          : snapshot.goodWindows >= config.goodWindowsForUpgrade;
        if (!eligible) {
          candidates.push({ ...trace, status: "hysteresis" });
          return !truncated;
        }
      }
      const rank =
        mode === "B6" && !recovery
          ? legacyScore(result, snapshot)
          : result.objective;
      const qualifies =
        rank !== null && (recovery || mode === "B6" || rank > config.theta);
      candidates.push({
        ...trace,
        status: qualifies ? "eligible" : "threshold",
      });
      if (!qualifies) return !truncated;
      if (
        !best ||
        rank > bestRank + config.tieEpsilon ||
        (Math.abs(rank - bestRank) <= config.tieEpsilon &&
          (result.newBytes < best.newBytes ||
            (result.newBytes === best.newBytes &&
              compareIds(result.edgeIds, best.edgeIds) < 0)))
      ) {
        best = result;
        bestRank = rank;
      }
      return !truncated;
    }

    if (visualSearch) {
      for (const { ids, upper } of visualCandidates) {
        if (upper <= config.theta || upper < bestRank - config.tieEpsilon)
          break;
        if (!consider(ids)) break;
      }
    } else {
      for (const ids of mode === "X" ? jointCandidates : singles) {
        if (!consider(ids)) break;
      }
    }
    const seed = best as Evaluation | null;
    if (
      mode === "X" &&
      config.enableOnlineExpansion &&
      seed &&
      seed.edgeIds.length < config.groupSizeCap &&
      !truncated
    ) {
      const usedScenes = new Set(
        seed.edgeIds.map((id) => edges.get(id)?.sceneId),
      );
      for (const [id] of singles) {
        if (
          id &&
          !usedScenes.has(edges.get(id)?.sceneId) &&
          !consider([...seed.edgeIds, id].sort(lexical))
        )
          break;
      }
    }
    if (control?.signal?.aborted) {
      best = null;
      truncated = true;
      return complete("stay");
    }
    return complete(
      best
        ? recovery
          ? "recovery"
          : "selected"
        : recovery
          ? "degraded_unavailable"
          : "stay",
    );
  }

  return {
    config,
    edges: edges as ReadonlyMap<string, PolicyEdge>,
    validEdge,
    dependencies: (edgeId: string): readonly string[] =>
      closures.get(edgeId) ?? [],
    evaluate,
    select,
    unsafe,
  };
}

export type Policy = ReturnType<typeof createPolicy>;
