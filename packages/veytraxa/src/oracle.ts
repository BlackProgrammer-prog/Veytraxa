import type { OptimizationAlgorithm } from "./optimization.js";
import { compareEvaluations } from "./policy.js";
import type { CostModel, Evaluation, Policy, Snapshot } from "./policy.js";

/** Exhaustive one-horizon oracle. Production bootstrap never imports this module. */
export function exactOracle(
  policy: Policy,
  snapshot: Snapshot,
  model: CostModel,
  interrupted?: () => boolean,
) {
  const byScene = new Map<string, string[]>();
  for (const [id, edge] of policy.edges) {
    if (!policy.validEdge(edge, snapshot, false)) continue;
    const actions = byScene.get(edge.sceneId) ?? [];
    actions.push(id);
    byScene.set(edge.sceneId, actions);
  }
  const options = [...byScene.entries()].sort().map(([, ids]) => ids.sort());
  const configurations = options.reduce(
    (total, actions) => total * (actions.length + 1),
    1,
  );
  if (
    !Number.isSafeInteger(configurations) ||
    configurations > policy.config.oracleMaxConfigurations
  ) {
    throw new Error("Oracle configuration cap exceeded");
  }
  let best: Evaluation | null = null;
  const listing: string[] = [];
  let explored = 0;
  let truncated = false;
  function enumerate(scene: number) {
    if (truncated || interrupted?.()) {
      truncated = true;
      return;
    }
    const actions = options[scene];
    if (!actions) {
      explored++;
      if (listing.length === 0) return;
      const evaluation = policy.evaluate(
        listing,
        snapshot,
        model,
        false,
        interrupted,
        options.length,
      );
      if (
        evaluation &&
        evaluation.objective > 0 &&
        (!best ||
          compareEvaluations(evaluation, best, policy.config.tieEpsilon) < 0)
      )
        best = evaluation;
      return;
    }
    enumerate(scene + 1);
    for (const id of actions) {
      listing.push(id);
      enumerate(scene + 1);
      listing.pop();
    }
  }
  enumerate(0);
  return {
    evaluation: best as Evaluation | null,
    explored,
    truncated: truncated || Boolean(interrupted?.()),
  };
}

export function oracleGap(
  oracle: Evaluation | null,
  selected: Evaluation | null,
) {
  const optimum = oracle?.objective ?? 0;
  const absolute = optimum - (selected?.objective ?? 0);
  return { absolute, relative: optimum > 0 ? absolute / optimum : null };
}

/** Register explicitly for bounded offline studies. The browser does not import it. */
export const exhaustiveOptimizer: OptimizationAlgorithm = {
  id: "exact-oracle",
  version: "0.2.0",
  capabilities: { groups: true, signedEnergy: true, exact: true },
  optimize(
    policy,
    {
      snapshot,
      model,
      clock,
      budgetMs = policy.config.selectorBudgetMs,
      signal,
    },
  ) {
    if (!Number.isFinite(budgetMs) || budgetMs < 0)
      throw new RangeError("Invalid oracle budget");
    const start = clock.now();
    const expired = () =>
      Boolean(signal?.aborted) || clock.now() >= start + budgetMs;
    const result = expired()
      ? { evaluation: null, explored: 0, truncated: true }
      : exactOracle(policy, snapshot, model, expired);
    const evaluation = signal?.aborted ? null : result.evaluation;
    return {
      mode: "X",
      evaluation,
      reason: evaluation ? "selected" : "stay",
      explored: result.explored,
      truncated: result.truncated,
      candidates: [],
      elapsedMs: Math.max(0, clock.now() - start),
      energyUnavailable: evaluation?.deltaEnergyJ == null,
    };
  },
};
