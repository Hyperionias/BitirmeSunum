// =============================================================================
// contextual-bandit.ts
// -----------------------------------------------------------------------------
// This module contains the tabular contextual bandit class and helper
// structures for the F1 learned memory policy.
// Inputs: a memory candidate (MemoryCandidate) and its features.
// Outputs: the selected action (PolicyAction), updated Q values and an
// exportable context table (contexts).
// Role in the project: learn, from player-feedback rewards, for which memory
// candidates to ask for confirmation (ask_confirmation) or skip
// (skip_candidate).
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import { extractContextKey, isDirectApproval } from './features.js';

// Defines the bandit hyperparameters: epsilon schedule and random seed.
export interface BanditHyperparameters {
  readonly epsilon_start: number;
  readonly epsilon_min: number;
  readonly epsilon_decay: number;
  readonly random_seed: number;
}

// Default bandit hyperparameters; fixed seed for reproducibility.
export const DEFAULT_BANDIT_PARAMS: BanditHyperparameters = {
  epsilon_start: 0.3,
  epsilon_min: 0.05,
  epsilon_decay: 0.95,
  random_seed: 22011645,
};

// Holds each action's Q value and selection counters for a context.
export interface ContextQValues {
  ask_confirmation: number;
  skip_candidate: number;
  counts: {
    ask_confirmation: number;
    skip_candidate: number;
  };
}

// Linear congruential generator (LCG) for reproducible randomness.
/**
 * Deterministic LCG PRNG for reproducible experiments
 */
export class DeterministicRandom {
  private state: number;

  constructor(seed: number) {
    this.state = (seed ^ 0x5deece66d) >>> 0;
  }

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 4294967296;
  }
}

// F1 tabular contextual bandit: uses a Q table partitioned by context key.
export class ContextualBandit {
  readonly policyVersion = 'F1-tabular-bandit';
  private epsilon: number;
  private readonly params: BanditHyperparameters;
  private readonly prng: DeterministicRandom;
  private readonly table = new Map<string, ContextQValues>();

  constructor(
    params: Partial<BanditHyperparameters> = {},
    initialContexts?: Record<string, ContextQValues>,
  ) {
    this.params = { ...DEFAULT_BANDIT_PARAMS, ...params };
    this.epsilon = this.params.epsilon_start;
    this.prng = new DeterministicRandom(this.params.random_seed);

    if (initialContexts) {
      for (const [key, val] of Object.entries(initialContexts)) {
        this.table.set(key, {
          ask_confirmation: val.ask_confirmation,
          skip_candidate: val.skip_candidate,
          counts: { ...val.counts },
        });
      }
    }
  }

  // Returns the current epsilon (exploration rate).
  getEpsilon(): number {
    return this.epsilon;
  }

  // Gets the Q table entry for the given context key; creates it if missing.
  private getOrCreateContext(contextKey: string): ContextQValues {
    let entry = this.table.get(contextKey);
    if (!entry) {
      entry = {
        ask_confirmation: 0.0,
        skip_candidate: 0.0,
        counts: {
          ask_confirmation: 0,
          skip_candidate: 0,
        },
      };
      this.table.set(contextKey, entry);
    }
    return entry;
  }

  // Selects an action for the candidate; confirmation on direct approval, otherwise epsilon-greedy.
  /**
   * Epsilon-greedy action selection.
   * When explore is false, selects fully greedily (test/inference mode).
   */
  selectAction(candidate: MemoryCandidate, explore = true): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    const contextKey = extractContextKey(candidate.features);

    if (explore) {
      const entry = this.getOrCreateContext(contextKey);
      if (this.prng.next() < this.epsilon) {
        return this.prng.next() < 0.5 ? 'ask_confirmation' : 'skip_candidate';
      }
      if (entry.ask_confirmation > entry.skip_candidate) {
        return 'ask_confirmation';
      }
      if (entry.skip_candidate > entry.ask_confirmation) {
        return 'skip_candidate';
      }
      return 'ask_confirmation';
    }

    // Greedy evaluation/inference must never mutate the Q-table with unseen dev/test context keys.
    const entry = this.table.get(contextKey);
    if (!entry) {
      return 'ask_confirmation';
    }

    if (entry.ask_confirmation > entry.skip_candidate) {
      return 'ask_confirmation';
    } else if (entry.skip_candidate > entry.ask_confirmation) {
      return 'skip_candidate';
    } else {
      // On an initial tie, ask for confirmation to be safe
      return 'ask_confirmation';
    }
  }

  // Updates the Q value of the selected action with an incremental mean.
  /**
   * Updates the Q value with an incremental mean:
   * Q(c, a) <- Q(c, a) + (1 / N(c, a)) * (reward - Q(c, a))
   */
  update(candidate: MemoryCandidate, action: PolicyAction, reward: number): void {
    const contextKey = extractContextKey(candidate.features);
    const entry = this.getOrCreateContext(contextKey);

    entry.counts[action] += 1;
    const n = entry.counts[action];
    entry[action] += (1 / n) * (reward - entry[action]);
  }

  // Decays epsilon exponentially down to the minimum bound.
  decayEpsilon(): void {
    this.epsilon = Math.max(this.params.epsilon_min, this.epsilon * this.params.epsilon_decay);
  }

  // Converts the Q table into a serializable record and returns it.
  exportContexts(): Record<string, ContextQValues> {
    const result: Record<string, ContextQValues> = {};
    for (const [k, v] of this.table.entries()) {
      result[k] = {
        ask_confirmation: v.ask_confirmation,
        skip_candidate: v.skip_candidate,
        counts: { ...v.counts },
      };
    }
    return result;
  }
}
