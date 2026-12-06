// =============================================================================
// simulated-player.ts
// -----------------------------------------------------------------------------
// This module produces simulated feedback for training and evaluation
// without real player feedback.
// Inputs: memory candidate, selected action, importance label, split and policy version.
// Outputs: a FeedbackRecord produced according to the reward table.
// Role in the project: provide a supervised-like reward signal for bandit
// training; makes policy learning possible without a real player.
// =============================================================================

import { randomUUID } from 'node:crypto';
import type {
  CandidateId,
  DatasetSplit,
  FeedbackId,
  FeedbackRecord,
  MemoryCandidate,
  PolicyAction,
} from '../domain/types.js';
import { DeterministicRandom } from './contextual-bandit.js';

// Defines the simulated rewards for each importance/action combination.
export interface RewardTable {
  readonly important_and_asked: number;
  readonly important_and_skipped: number;
  readonly unimportant_and_skipped: number;
  readonly unimportant_and_asked: number;
}

// Default reward table: asking about important items is rewarded, needless asking is mildly penalized.
export const DEFAULT_REWARD_TABLE: RewardTable = {
  important_and_asked: 1.0,
  important_and_skipped: -1.0,
  unimportant_and_skipped: 0.5,
  unimportant_and_asked: -0.25,
};

// Class that produces simulated player feedback according to the reward table,
// with optional deterministic approval-fatigue noise (noiseRate in [0, 1]).
export class SimulatedPlayer {
  private readonly prng: DeterministicRandom;

  constructor(
    private readonly rewardTable: RewardTable = DEFAULT_REWARD_TABLE,
    private readonly noiseRate: number = 0,
    seed: number = 22011645,
  ) {
    this.prng = new DeterministicRandom(seed);
  }

  // Determines the reward and player response from the importance label and selected action.
  /**
   * Produces simulated feedback for a memory candidate and the action chosen by the policy.
   */
  evaluateCandidate(
    candidate: MemoryCandidate,
    action: PolicyAction,
    importanceLabel: 'important' | 'unimportant',
    split: DatasetSplit,
    policyVersion: string,
  ): FeedbackRecord {
    const noisyFlip = this.noiseRate > 0 && this.prng.next() < this.noiseRate;
    const effectiveLabel: 'important' | 'unimportant' = noisyFlip
      ? importanceLabel === 'important'
        ? 'unimportant'
        : 'important'
      : importanceLabel;

    let simulatedReward: number;
    let playerResponse: 'approved' | 'rejected' | null;

    // Important candidate: asking yields approval and +1, skipping yields -1.
    if (effectiveLabel === 'important') {
      if (action === 'ask_confirmation') {
        simulatedReward = this.rewardTable.important_and_asked;
        playerResponse = 'approved';
      } else {
        simulatedReward = this.rewardTable.important_and_skipped;
        playerResponse = null;
      }
    } else {
      // Unimportant candidate: skipping yields +0.5, asking yields rejection and -0.25.
      if (action === 'skip_candidate') {
        simulatedReward = this.rewardTable.unimportant_and_skipped;
        playerResponse = null;
      } else {
        simulatedReward = this.rewardTable.unimportant_and_asked;
        playerResponse = 'rejected';
      }
    }

    // Creates a simulated feedback record with a unique fb_ id.
    const feedbackRecord: FeedbackRecord = {
      schema_version: '1.0',
      feedback_id: `fb_${randomUUID()}` as FeedbackId,
      candidate_id: candidate.candidate_id,
      policy_version: policyVersion,
      split,
      importance_label: effectiveLabel,
      policy_action: action,
      simulated_reward: simulatedReward,
      player_response: playerResponse,
      created_at: new Date().toISOString(),
    };

    return feedbackRecord;
  }
}
