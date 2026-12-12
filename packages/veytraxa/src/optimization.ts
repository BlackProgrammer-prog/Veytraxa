import { createPolicy } from "./policy.js";
import type {
  CostModel,
  Decision,
  Evaluation,
  Mode,
  Policy,
  PolicyConfig,
  PolicyInput,
  SelectionControl,
  Snapshot,
} from "./policy.js";

export interface OptimizationRequest extends SelectionControl {
  readonly snapshot: Snapshot;
  readonly model: CostModel;
  readonly clock: { now(): number };
}

export interface OptimizationAlgorithm {
  readonly id: string;
  readonly version: string;
  readonly capabilities: Readonly<{
    groups: boolean;
    signedEnergy: boolean;
    exact: boolean;
  }>;
  /** Providers cooperate with the deadline and cancellation. The caller owns dispatch. */
  optimize(policy: Policy, request: OptimizationRequest): Decision;
}

function provider(id: string, mode: Mode): OptimizationAlgorithm {
  return {
    id,
    version: "0.2.0",
    capabilities: {
      groups: mode === "X",
      signedEnergy: mode !== "B6",
      exact: false,
    },
    optimize(policy, request) {
      return policy.select(
        mode,
        request.snapshot,
        request.model,
        request.clock,
        request,
      );
    },
  };
}

export const parsX = provider("pars-x", "X");
export const sharedCostGreedy = provider("shared-cost-greedy", "B7");
export const legacyPars = provider("legacy-pars", "B6");

export function createOptimizerRegistry(
  algorithms: readonly OptimizationAlgorithm[] = [
    parsX,
    sharedCostGreedy,
    legacyPars,
  ],
) {
  const providers = new Map<string, OptimizationAlgorithm>();
  const registry = {
    register(algorithm: OptimizationAlgorithm) {
      if (!algorithm.id || !algorithm.version || providers.has(algorithm.id))
        throw new Error(
          `Invalid or duplicate optimization provider: ${algorithm.id}`,
        );
      providers.set(algorithm.id, algorithm);
    },
    list() {
      return [...providers.values()];
    },
    get(id: string) {
      const algorithm = providers.get(id);
      if (!algorithm) throw new Error(`Unknown optimization provider: ${id}`);
      return algorithm;
    },
  };
  for (const algorithm of algorithms) registry.register(algorithm);
  return registry;
}

export function createOptimizationSession(
  input: PolicyInput,
  config: PolicyConfig,
) {
  return createPolicy(input, config);
}

// Recompute feasibility and costs from a fresh snapshot at a trusted dispatch boundary.
export function validateOptimizationResult(
  policy: Policy,
  result: Decision,
  request: OptimizationRequest,
): Evaluation | null {
  if (request.signal?.aborted || !result.evaluation) return null;
  const recovery = result.reason === "recovery";
  if (recovery && !policy.unsafe(request.snapshot, request.model)) return null;
  return policy.evaluate(
    result.evaluation.edgeIds,
    request.snapshot,
    request.model,
    recovery,
  );
}
