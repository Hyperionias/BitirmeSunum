// =============================================================================
// inference.ts
// -----------------------------------------------------------------------------
// This module produces action decisions in inference/test mode with the trained
// bandit policy; it uses policy.json strictly read-only.
// Inputs: a memory candidate (MemoryCandidate) and the loaded policy state.
// Outputs: an ask_confirmation or skip_candidate action.
// Role in the project: make safe, greedy decisions in game and during tests
// without updating the policy.
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import type { BanditPolicyState, PolicyStorageManager } from '../storage/read-only-policy.js';
import { extractContextKey, isDirectApproval } from './features.js';
import { LinearContextualBandit, type LinearBanditModelState } from './linear-bandit.js';

export interface PolicyInferenceScore {
  readonly action: PolicyAction;
  readonly qAsk: number;
  readonly qSkip: number;
  readonly algorithm: string;
}

// Read-only inference class; loads the policy state and decides greedily.
export class PolicyInference {
  private policyState: BanditPolicyState | null = null;

  // Constructed with an optional storage manager and initial state.
  constructor(
    private readonly policyStorage?: PolicyStorageManager,
    initialState?: BanditPolicyState,
  ) {
    if (initialState) {
      this.policyState = initialState;
    }
  }

  // Loads the policy state from storage; uses the current state if there is no storage.
  async load(): Promise<BanditPolicyState> {
    if (!this.policyStorage) {
      if (this.policyState) return this.policyState;
      throw new Error('PolicyStorageManager was not provided.');
    }
    this.policyState = await this.policyStorage.loadPolicy();
    return this.policyState;
  }

  // Returns the loaded policy state; throws if not loaded yet.
  getPolicyState(): BanditPolicyState {
    if (!this.policyState) {
      throw new Error('Policy not loaded yet. Call load() first.');
    }
    return this.policyState;
  }

  // Computes action scores and decision for both tabular and LinUCB policies.
  score(candidate: MemoryCandidate): PolicyInferenceScore {
    const algorithm = this.policyState?.algorithm ?? 'unloaded_fallback';
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return { action: 'ask_confirmation', qAsk: 1, qSkip: -1, algorithm };
    }

    if (!this.policyState) {
      return { action: 'ask_confirmation', qAsk: 0, qSkip: 0, algorithm };
    }

    const linearModel = this.policyState.contexts['__linear_model__'] as LinearBanditModelState | undefined;
    if (this.policyState.algorithm === 'linear_contextual_bandit_linucb' && linearModel?.weights) {
      const pred = LinearContextualBandit.predictFromWeights(linearModel.weights, candidate.features);
      const action: PolicyAction =
        pred.ask_confirmation >= pred.skip_candidate ? 'ask_confirmation' : 'skip_candidate';
      return {
        action,
        qAsk: Number(pred.ask_confirmation.toFixed(4)),
        qSkip: Number(pred.skip_candidate.toFixed(4)),
        algorithm,
      };
    }

    const contextKey = extractContextKey(candidate.features);
    const contexts = this.policyState.contexts as Record<
      string,
      { ask_confirmation: number; skip_candidate: number } | undefined
    >;
    const entry = contexts[contextKey];

    if (!entry) {
      return { action: 'ask_confirmation', qAsk: 0, qSkip: 0, algorithm };
    }

    const action: PolicyAction =
      entry.skip_candidate > entry.ask_confirmation ? 'skip_candidate' : 'ask_confirmation';
    return {
      action,
      qAsk: entry.ask_confirmation,
      qSkip: entry.skip_candidate,
      algorithm,
    };
  }

  // Decides for the candidate with the loaded policy; asks for confirmation in unknown contexts.
  /**
   * Inference / test mode action decision.
   * SAFETY RULE: policy.json must never be modified or trained during inference.
   */
  decide(candidate: MemoryCandidate): PolicyAction {
    return this.score(candidate).action;
  }
}
