/**
 * linear-bandit.ts - Disjoint LinUCB Linear Contextual Bandit for F1 Memory Policy.
 *
 * Unlike the tabular bandit (which treats each of 288 discrete context keys independently
 * and fails to generalize to unseen feature combinations), LinUCB learns a shared linear
 * reward model theta_a^T * x for each action using ridge regression (A_a = lambda*I + sum x x^T)
 * and upper confidence bound exploration.
 */

import type { CandidateFeatures, MemoryCandidate, PolicyAction } from '../domain/types.js';
import { isDirectApproval } from './features.js';

export const LINEAR_FEATURE_NAMES = [
  'bias',
  'type_named_place',
  'type_chest_location',
  'type_resource_location',
  'type_player_fact',
  'explicit_memory_request',
  'player_named_location',
  'task_relevance',
  'contains_resource',
  'contains_chest',
  'novelty_high',
  'novelty_medium',
  'novelty_low',
  'similar_record_exists',
  'chest_and_duplicate',
  'relevant_and_novel',
] as const;

export const LINEAR_FEATURE_DIM = LINEAR_FEATURE_NAMES.length;

export interface LinearBanditHyperparameters {
  readonly alpha: number;
  readonly ridge_lambda: number;
}

export const DEFAULT_LINEAR_BANDIT_PARAMS: LinearBanditHyperparameters = {
  alpha: 0.45,
  ridge_lambda: 1.0,
};

export interface LinearBanditModelState {
  readonly algorithm: 'linear_contextual_bandit_linucb';
  readonly feature_names: readonly string[];
  readonly alpha: number;
  readonly ridge_lambda: number;
  readonly counts: {
    readonly ask_confirmation: number;
    readonly skip_candidate: number;
  };
  readonly weights: {
    readonly ask_confirmation: readonly number[];
    readonly skip_candidate: readonly number[];
  };
}

export interface LinearCandidateScore {
  readonly ask_confirmation: number;
  readonly skip_candidate: number;
  readonly ucb_ask: number;
  readonly ucb_skip: number;
}

/** Converts CandidateFeatures into a fixed 16-dimensional feature vector. */
export function featurizeCandidate(features: CandidateFeatures): number[] {
  const b = (v: boolean): number => (v ? 1 : 0);
  return [
    1,
    features.candidate_type === 'named_place' ? 1 : 0,
    features.candidate_type === 'chest_location' ? 1 : 0,
    features.candidate_type === 'resource_location' ? 1 : 0,
    features.candidate_type === 'player_fact' ? 1 : 0,
    b(features.explicit_memory_request),
    b(features.player_named_location),
    b(features.task_relevance),
    b(features.contains_resource),
    b(features.contains_chest),
    features.novelty === 'high' ? 1 : 0,
    features.novelty === 'medium' ? 1 : 0,
    features.novelty === 'low' ? 1 : 0,
    b(features.similar_record_exists),
    b(features.contains_chest && features.similar_record_exists),
    b(features.task_relevance && !features.similar_record_exists),
  ];
}

function createIdentityScaled(dim: number, scale: number): number[][] {
  return Array.from({ length: dim }, (_, r) =>
    Array.from({ length: dim }, (_, c) => (r === c ? scale : 0)),
  );
}

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length && i < b.length; i++) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

function matVec(mat: readonly (readonly number[])[], vec: readonly number[]): number[] {
  return mat.map((row) => dot(row, vec));
}

/** Gauss-Jordan elimination for inverting a small symmetric positive-definite matrix. */
function invertMatrix(matrix: readonly (readonly number[])[]): number[][] {
  const n = matrix.length;
  const aug: number[][] = matrix.map((row, r) => [
    ...row,
    ...Array.from({ length: n }, (_, c) => (r === c ? 1 : 0)),
  ]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(aug[r]![col]!);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivotRow]!;
      aug[pivotRow] = tmp;
    }

    const pivot = aug[col]![col]!;
    if (Math.abs(pivot) < 1e-12) {
      return createIdentityScaled(n, 1);
    }

    const pRow = aug[col]!;
    for (let j = 0; j < 2 * n; j++) {
      pRow[j] = pRow[j]! / pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r]![col]!;
      if (factor === 0) continue;
      const rRow = aug[r]!;
      for (let j = 0; j < 2 * n; j++) {
        rRow[j] = rRow[j]! - factor * pRow[j]!;
      }
    }
  }

  return aug.map((row) => row.slice(n));
}

interface ArmState {
  readonly A: number[][];
  readonly b: number[];
  count: number;
  theta: number[];
  aInv: number[][];
}

function makeArm(dim: number, lambda: number): ArmState {
  const A = createIdentityScaled(dim, lambda);
  return {
    A,
    b: Array.from({ length: dim }, () => 0),
    count: 0,
    theta: Array.from({ length: dim }, () => 0),
    aInv: createIdentityScaled(dim, 1 / lambda),
  };
}

/** Disjoint LinUCB contextual bandit supporting generalized F1 memory policy learning. */
export class LinearContextualBandit {
  readonly policyVersion = 'F1-linear-linucb';
  private readonly params: LinearBanditHyperparameters;
  private readonly arms: Record<PolicyAction, ArmState>;

  constructor(params: Partial<LinearBanditHyperparameters> = {}) {
    this.params = { ...DEFAULT_LINEAR_BANDIT_PARAMS, ...params };
    this.arms = {
      ask_confirmation: makeArm(LINEAR_FEATURE_DIM, this.params.ridge_lambda),
      skip_candidate: makeArm(LINEAR_FEATURE_DIM, this.params.ridge_lambda),
    };
  }

  public scoreCandidate(candidate: MemoryCandidate): LinearCandidateScore {
    const x = featurizeCandidate(candidate.features);
    const askArm = this.arms.ask_confirmation;
    const skipArm = this.arms.skip_candidate;

    const meanAsk = dot(askArm.theta, x);
    const meanSkip = dot(skipArm.theta, x);

    const varAsk = Math.max(0, dot(x, matVec(askArm.aInv, x)));
    const varSkip = Math.max(0, dot(x, matVec(skipArm.aInv, x)));

    return {
      ask_confirmation: meanAsk,
      skip_candidate: meanSkip,
      ucb_ask: meanAsk + this.params.alpha * Math.sqrt(varAsk),
      ucb_skip: meanSkip + this.params.alpha * Math.sqrt(varSkip),
    };
  }

  public selectAction(candidate: MemoryCandidate, explore = true): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    const s = this.scoreCandidate(candidate);
    if (explore) {
      return s.ucb_ask >= s.ucb_skip ? 'ask_confirmation' : 'skip_candidate';
    }
    return s.ask_confirmation >= s.skip_candidate ? 'ask_confirmation' : 'skip_candidate';
  }

  public update(candidate: MemoryCandidate, action: PolicyAction, reward: number): void {
    const x = featurizeCandidate(candidate.features);
    const arm = this.arms[action];
    arm.count += 1;

    for (let i = 0; i < LINEAR_FEATURE_DIM; i++) {
      arm.b[i] = (arm.b[i] ?? 0) + reward * (x[i] ?? 0);
      const row = arm.A[i]!;
      for (let j = 0; j < LINEAR_FEATURE_DIM; j++) {
        row[j] = (row[j] ?? 0) + (x[i] ?? 0) * (x[j] ?? 0);
      }
    }

    arm.aInv = invertMatrix(arm.A);
    arm.theta = matVec(arm.aInv, arm.b);
  }

  public exportModel(): LinearBanditModelState {
    return {
      algorithm: 'linear_contextual_bandit_linucb',
      feature_names: [...LINEAR_FEATURE_NAMES],
      alpha: this.params.alpha,
      ridge_lambda: this.params.ridge_lambda,
      counts: {
        ask_confirmation: this.arms.ask_confirmation.count,
        skip_candidate: this.arms.skip_candidate.count,
      },
      weights: {
        ask_confirmation: this.arms.ask_confirmation.theta.map((v) => Number(v.toFixed(6))),
        skip_candidate: this.arms.skip_candidate.theta.map((v) => Number(v.toFixed(6))),
      },
    };
  }

  public static predictFromWeights(
    weights: LinearBanditModelState['weights'],
    features: CandidateFeatures,
  ): { ask_confirmation: number; skip_candidate: number } {
    const x = featurizeCandidate(features);
    return {
      ask_confirmation: dot(weights.ask_confirmation, x),
      skip_candidate: dot(weights.skip_candidate, x),
    };
  }
}
