// =============================================================================
// train.ts
// -----------------------------------------------------------------------------
// This module runs the training loop of the tabular contextual bandit and saves
// the trained policy to disk.
// Inputs: training and development candidates, storage manager and training options.
// Outputs: trained policy state, bandit object, final epsilon and development score.
// Role in the project: produce the F1 policy; prevent test data leakage and
// save the policy only in training mode.
// =============================================================================

import type { PolicyStorageManager, BanditPolicyState } from '../storage/read-only-policy.js';
import { ContextualBandit, DEFAULT_BANDIT_PARAMS, type BanditHyperparameters } from './contextual-bandit.js';
import { LinearContextualBandit, type LinearBanditHyperparameters } from './linear-bandit.js';
import type { LabeledCandidate } from './datasets.js';
import { SimulatedPlayer, type RewardTable } from './simulated-player.js';
import type { MemoryPolicyConfig } from '../config/schema.js';

// Derives training options from config/agent/memory-policy.json values.
// This way the reward table and epsilon schedule come from config rather than being hard-coded.
export function trainingOptionsFromMemoryPolicy(policy: MemoryPolicyConfig): Pick<TrainingOptions, 'hyperparameters' | 'rewardTable'> {
  return {
    hyperparameters: {
      epsilon_start: policy.algorithm.epsilon_start,
      epsilon_min: policy.algorithm.epsilon_min,
      epsilon_decay: policy.algorithm.epsilon_decay,
      random_seed: policy.algorithm.random_seed,
    },
    rewardTable: policy.reward_table,
  };
}

// Summarizes the training output: policy, bandit, final epsilon, development score and episode reward curve.
export interface TrainingResult {
  readonly trainedPolicy: BanditPolicyState;
  readonly bandit: ContextualBandit;
  readonly finalEpsilon: number;
  readonly developmentScore: number;
  readonly episodeRewards: readonly number[];
}

export interface LinearTrainingResult {
  readonly trainedPolicy: BanditPolicyState;
  readonly bandit: LinearContextualBandit;
  readonly developmentScore: number;
  readonly episodeRewards: readonly number[];
}

// Optional options configuring the training loop.
export interface TrainingOptions {
  readonly episodes?: number;
  readonly hyperparameters?: Partial<BanditHyperparameters>;
  readonly linearHyperparameters?: Partial<LinearBanditHyperparameters>;
  readonly policyVersion?: string;
  // Whether the policy is frozen at the end of training (default: true).
  // The experiment schema requires requires_frozen_policy: true.
  readonly freeze?: boolean;
  // Reward table of the simulated player (default: DEFAULT_REWARD_TABLE).
  readonly rewardTable?: RewardTable;
  // Optional deterministic approval-fatigue noise rate in [0, 1] for training robustness experiments.
  readonly noiseRate?: number;
}

// Runs the training loop, computes the development score and saves the policy.
/**
 * Runs the training loop for the tabular contextual bandit and saves the policy.
 * SAFETY RULE: Test data must never be included in training or parameter tuning.
 */
export async function trainBanditPolicy(
  trainingData: readonly LabeledCandidate[],
  developmentData: readonly LabeledCandidate[],
  policyStorage: PolicyStorageManager,
  options: TrainingOptions = {},
): Promise<TrainingResult> {
  // 1. Safety check: prevent test data leakage
  const hasTestLeakage = trainingData.some((d) => d.split === 'test') || developmentData.some((d) => d.split === 'test');
  if (hasTestLeakage) {
    throw new Error('SAFETY VIOLATION: Test data must not be included in the training or development set!');
  }

  const episodes = options.episodes ?? 10;
  const policyVersion = options.policyVersion ?? '0.1.0-trained';
  const bandit = new ContextualBandit(options.hyperparameters);
  const player = new SimulatedPlayer(
    options.rewardTable,
    options.noiseRate ?? 0,
    options.hyperparameters?.random_seed ?? DEFAULT_BANDIT_PARAMS.random_seed,
  );
  const episodeRewards: number[] = [];

  // 2. Training loop
  for (let ep = 0; ep < episodes; ep++) {
    let epReward = 0;
    for (const item of trainingData) {
      const action = bandit.selectAction(item.candidate, true);
      const feedback = player.evaluateCandidate(
        item.candidate,
        action,
        item.importance_label,
        'train',
        policyVersion,
      );
      bandit.update(item.candidate, action, feedback.simulated_reward);
      bandit.decayEpsilon();
      epReward += feedback.simulated_reward;
    }
    episodeRewards.push(Number(epReward.toFixed(4)));
  }

  // 3. Greedy evaluation on the development (validation) set (clean labels, no noise)
  const devPlayer = new SimulatedPlayer(options.rewardTable, 0);
  let totalDevReward = 0;
  for (const item of developmentData) {
    const action = bandit.selectAction(item.candidate, false); // Exploration off (greedy)
    const feedback = devPlayer.evaluateCandidate(
      item.candidate,
      action,
      item.importance_label,
      'development',
      policyVersion,
    );
    totalDevReward += feedback.simulated_reward;
  }
  // Without development data the score is taken as zero.
  const avgDevScore = developmentData.length > 0 ? totalDevReward / developmentData.length : 0;

  // 4. Prepare the policy state and save it ONLY in training mode
  const trainedPolicyState: BanditPolicyState = {
    schema_version: '1.0',
    policy_version: policyVersion,
    algorithm: 'tabular_contextual_bandit',
    selection: 'epsilon_greedy',
    random_seed: options.hyperparameters?.random_seed ?? DEFAULT_BANDIT_PARAMS.random_seed,
    trained: true,
    frozen: options.freeze ?? true,
    trained_at: new Date().toISOString(),
    training_examples: trainingData.length,
    development_examples: developmentData.length,
    reward_table_version: '0.1.0',
    contexts: bandit.exportContexts() as unknown as Record<string, unknown>,
  };

  await policyStorage.savePolicy(trainedPolicyState, 'training');

  return {
    trainedPolicy: trainedPolicyState,
    bandit,
    finalEpsilon: bandit.getEpsilon(),
    developmentScore: avgDevScore,
    episodeRewards,
  };
}

/**
 * Trains a LinUCB Linear Contextual Bandit policy (F1-LinUCB) that generalizes across unseen
 * feature combinations, validates on developmentData, and persists frozen policy.json.
 */
export async function trainLinearBanditPolicy(
  trainingData: readonly LabeledCandidate[],
  developmentData: readonly LabeledCandidate[],
  policyStorage: PolicyStorageManager,
  options: TrainingOptions = {},
): Promise<LinearTrainingResult> {
  const hasTestLeakage = trainingData.some((d) => d.split === 'test') || developmentData.some((d) => d.split === 'test');
  if (hasTestLeakage) {
    throw new Error('SAFETY VIOLATION: Test data must not be included in the training or development set!');
  }

  const episodes = options.episodes ?? 10;
  const policyVersion = options.policyVersion ?? '0.2.0-linucb-trained';
  const bandit = new LinearContextualBandit(options.linearHyperparameters);
  const seed = options.hyperparameters?.random_seed ?? DEFAULT_BANDIT_PARAMS.random_seed;
  const player = new SimulatedPlayer(options.rewardTable, options.noiseRate ?? 0, seed);
  const episodeRewards: number[] = [];

  for (let ep = 0; ep < episodes; ep++) {
    let epReward = 0;
    for (const item of trainingData) {
      const action = bandit.selectAction(item.candidate, true);
      const feedback = player.evaluateCandidate(
        item.candidate,
        action,
        item.importance_label,
        'train',
        policyVersion,
      );
      bandit.update(item.candidate, action, feedback.simulated_reward);
      epReward += feedback.simulated_reward;
    }
    episodeRewards.push(Number(epReward.toFixed(4)));
  }

  const devPlayer = new SimulatedPlayer(options.rewardTable, 0);
  let totalDevReward = 0;
  for (const item of developmentData) {
    const action = bandit.selectAction(item.candidate, false);
    const feedback = devPlayer.evaluateCandidate(
      item.candidate,
      action,
      item.importance_label,
      'development',
      policyVersion,
    );
    totalDevReward += feedback.simulated_reward;
  }
  const avgDevScore = developmentData.length > 0 ? totalDevReward / developmentData.length : 0;

  const trainedPolicyState: BanditPolicyState = {
    schema_version: '1.0',
    policy_version: policyVersion,
    algorithm: 'linear_contextual_bandit_linucb',
    selection: 'linucb',
    random_seed: seed,
    trained: true,
    frozen: options.freeze ?? true,
    trained_at: new Date().toISOString(),
    training_examples: trainingData.length,
    development_examples: developmentData.length,
    reward_table_version: '0.1.0',
    contexts: {
      __linear_model__: bandit.exportModel(),
    },
  };

  await policyStorage.savePolicy(trainedPolicyState, 'training');

  return {
    trainedPolicy: trainedPolicyState,
    bandit,
    developmentScore: avgDevScore,
    episodeRewards,
  };
}
