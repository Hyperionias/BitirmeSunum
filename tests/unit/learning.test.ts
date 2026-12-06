/**
 * learning.test.ts - Interactive learning and contextual bandit unit tests.
 *
 * This file tests the modules under src/learning/:
 *   - Context key extraction and direct approval detection (features.ts).
 *   - Simulated player reward matrix (simulated-player.ts).
 *   - F0 fixed-rule baseline policy (fixed-policy.ts).
 *   - F1 Tabular Contextual Bandit algorithm (contextual-bandit.ts).
 *   - Dataset generation and test data isolation checks (datasets.ts).
 *   - Offline training and read-only inference (train.ts, inference.ts).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe, it } from 'node:test';
import type { CandidateId, CandidateFeatures, EventId, MemoryCandidate } from '../../src/domain/types.js';
import {
  ContextualBandit,
  DEFAULT_BANDIT_PARAMS,
  DEFAULT_REWARD_TABLE,
  DeterministicRandom,
  extractContextKey,
  FixedPolicy,
  generateDatasetSplits,
  isDirectApproval,
  loadDatasetSplit,
  persistDatasetSplits,
  PolicyInference,
  SimulatedPlayer,
  trainBanditPolicy,
  type LabeledCandidate,
} from '../../src/learning/index.js';
import { PolicyStorageManager } from '../../src/storage/read-only-policy.js';

// Helper that produces sample memory candidates for the tests.
function createDummyCandidate(
  overrides: Partial<MemoryCandidate> = {},
  featureOverrides: Partial<CandidateFeatures> = {},
): MemoryCandidate {
  const defaultFeatures: CandidateFeatures = {
    candidate_type: 'resource_location',
    explicit_memory_request: false,
    player_named_location: false,
    task_relevance: true,
    contains_resource: true,
    contains_chest: false,
    novelty: 'high',
    similar_record_exists: false,
    ...featureOverrides,
  };

  return {
    schema_version: '1.0',
    candidate_id: `cand_${randomUUID()}` as CandidateId,
    created_from_event_ids: [`evt_${randomUUID()}` as EventId],
    candidate_type: defaultFeatures.candidate_type,
    summary: 'Sample oak tree location',
    features: defaultFeatures,
    policy_action: 'ask_confirmation',
    status: 'pending',
    ...overrides,
  };
}

describe('Learning Module: Feature Extraction & Approval', () => {
  // Tests that direct approval phrases are detected correctly.
  it('detects direct approval phrases correctly', () => {
    assert.strictEqual(isDirectApproval('Please remember this bot'), true);
    assert.strictEqual(isDirectApproval('remember here, we will come back later'), true);
    assert.strictEqual(isDirectApproval('mark this as an important mine'), true);
    assert.strictEqual(isDirectApproval('save this coordinate'), true);
    assert.strictEqual(isDirectApproval('hello how are you'), false);
    assert.strictEqual(isDirectApproval('there is some wood here'), false);
  });

  // Tests that a discrete, unique context key is extracted from candidate features.
  it('produces the context key discretely and consistently', () => {
    const f1: CandidateFeatures = {
      candidate_type: 'named_place',
      explicit_memory_request: false,
      player_named_location: true,
      task_relevance: true,
      contains_resource: false,
      contains_chest: false,
      novelty: 'high',
      similar_record_exists: false,
    };
    const key1 = extractContextKey(f1);
    assert.strictEqual(key1, 'named_place:named:relevant:no_chest:no_resource:high:no_sim');

    const f2: CandidateFeatures = {
      ...f1,
      player_named_location: false,
      novelty: 'low',
    };
    const key2 = extractContextKey(f2);
    assert.strictEqual(key2, 'named_place:unnamed:relevant:no_chest:no_resource:low:no_sim');
    assert.notStrictEqual(key1, key2);
  });
});

describe('Learning Module: Simulated Player & Rewards', () => {
  const player = new SimulatedPlayer(DEFAULT_REWARD_TABLE);
  const cand = createDummyCandidate();

  // Tests that the player gives +1.0 when asked to confirm an important record.
  it('returns +1.0 and approved when confirmation is asked for an important candidate', () => {
    const fb = player.evaluateCandidate(cand, 'ask_confirmation', 'important', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, 1.0);
    assert.strictEqual(fb.player_response, 'approved');
    assert.strictEqual(fb.importance_label, 'important');
    assert.strictEqual(fb.policy_action, 'ask_confirmation');
    assert.ok(fb.feedback_id.startsWith('fb_'));
  });

  // Tests that the player gives a -1.0 penalty when an important record is skipped without asking.
  it('returns -1.0 and null when an important candidate is skipped (penalty)', () => {
    const fb = player.evaluateCandidate(cand, 'skip_candidate', 'important', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, -1.0);
    assert.strictEqual(fb.player_response, null);
  });

  // Tests that the player gives a +0.5 reward when an unimportant record is skipped silently.
  it('returns +0.5 and null when an unimportant candidate is skipped (silent approval)', () => {
    const fb = player.evaluateCandidate(cand, 'skip_candidate', 'unimportant', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, 0.5);
    assert.strictEqual(fb.player_response, null);
  });

  // Tests that the player gives a -0.25 penalty for an unnecessary question about an unimportant record.
  it('returns -0.25 and rejected when confirmation is asked for an unimportant candidate', () => {
    const fb = player.evaluateCandidate(cand, 'ask_confirmation', 'unimportant', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, -0.25);
    assert.strictEqual(fb.player_response, 'rejected');
  });
});

describe('Learning Module: Fixed Policy (F0 Baseline)', () => {
  const f0 = new FixedPolicy();

  // Tests that the fixed policy asks for confirmation on explicit approval phrases.
  it('always returns ask_confirmation for direct approval or direct_approve', () => {
    const directCand = createDummyCandidate({ policy_action: 'direct_approve' });
    assert.strictEqual(f0.decide(directCand), 'ask_confirmation');

    const phraseCand = createDummyCandidate({ summary: 'remember this, this is our home' });
    assert.strictEqual(f0.decide(phraseCand), 'ask_confirmation');
  });

  // Decides to ask for confirmation when a player-named place or a chest is present.
  it('returns ask_confirmation for a named place or chest', () => {
    const namedCand = createDummyCandidate({}, { player_named_location: true });
    assert.strictEqual(f0.decide(namedCand), 'ask_confirmation');

    const chestCand = createDummyCandidate({}, { contains_chest: true });
    assert.strictEqual(f0.decide(chestCand), 'ask_confirmation');
  });

  // Tests that ordinary, task-unrelated resources are skipped.
  it('returns skip_candidate for an ordinary or duplicate resource', () => {
    const routineCand = createDummyCandidate({}, {
      player_named_location: false,
      contains_chest: false,
      task_relevance: false,
      novelty: 'low',
      similar_record_exists: true,
    });
    assert.strictEqual(f0.decide(routineCand), 'skip_candidate');
  });
});

describe('Learning Module: Contextual Bandit (F1 Policy)', () => {
  // Tests that the deterministic PRNG produces the same series with the same seed.
  it('deterministic PRNG produces the same number sequence with the same seed', () => {
    const rng1 = new DeterministicRandom(22011645);
    const rng2 = new DeterministicRandom(22011645);

    const seq1 = [rng1.next(), rng1.next(), rng1.next()];
    const seq2 = [rng2.next(), rng2.next(), rng2.next()];
    assert.deepStrictEqual(seq1, seq2);
  });

  // Verifies Q values and visit counts are updated with the incremental mean formula.
  it('updates Q values and visit counts correctly with an incremental mean', () => {
    const bandit = new ContextualBandit({ epsilon_start: 0.0 }); // Exploration off.
    const cand = createDummyCandidate();

    // 1. Reward: +1.0
    bandit.update(cand, 'ask_confirmation', 1.0);
    let contexts = bandit.exportContexts();
    const key = extractContextKey(cand.features);
    assert.strictEqual(contexts[key]?.counts.ask_confirmation, 1);
    assert.strictEqual(contexts[key]?.ask_confirmation, 1.0);

    // 2. Reward: -1.0 -> Mean (1.0 + -1.0) / 2 = 0.0
    bandit.update(cand, 'ask_confirmation', -1.0);
    contexts = bandit.exportContexts();
    assert.strictEqual(contexts[key]?.counts.ask_confirmation, 2);
    assert.strictEqual(contexts[key]?.ask_confirmation, 0.0);

    // Give skip_candidate a +0.5 reward.
    bandit.update(cand, 'skip_candidate', 0.5);
    contexts = bandit.exportContexts();
    assert.strictEqual(contexts[key]?.counts.skip_candidate, 1);
    assert.strictEqual(contexts[key]?.skip_candidate, 0.5);

    // Now greedy selection must choose skip_candidate (0.5 > 0.0).
    const action = bandit.selectAction(cand, false);
    assert.strictEqual(action, 'skip_candidate');
  });

  // Tests that the epsilon exploration parameter decays each step down to the floor.
  it('decays epsilon down to the configured floor', () => {
    const bandit = new ContextualBandit({
      epsilon_start: 0.3,
      epsilon_decay: 0.5,
      epsilon_min: 0.05,
    });

    bandit.decayEpsilon(); // 0.15
    assert.strictEqual(bandit.getEpsilon(), 0.15);
    bandit.decayEpsilon(); // 0.075
    assert.strictEqual(bandit.getEpsilon(), 0.075);
    bandit.decayEpsilon(); // 0.05 (reaches the floor)
    assert.strictEqual(bandit.getEpsilon(), 0.05);
    bandit.decayEpsilon();
    assert.strictEqual(bandit.getEpsilon(), 0.05);
  });
});

describe('Learning Module: Datasets Generation & Isolation', () => {
  // Verifies that 30 training, 10 development and 20 test candidates are produced without duplicates.
  it('produces exactly 30 training, 10 development and 20 test candidates, fully isolated', () => {
    const splits = generateDatasetSplits();

    assert.strictEqual(splits.train.length, 30);
    assert.strictEqual(splits.development.length, 10);
    assert.strictEqual(splits.test.length, 20);

    // Event and candidate ids must be unique across the splits.
    const allCandIds = new Set<string>();
    const allEvtIds = new Set<string>();

    for (const split of ['train', 'development', 'test'] as const) {
      for (const item of splits[split]) {
        assert.ok(!allCandIds.has(item.candidate.candidate_id), `Duplicate candidate_id: ${item.candidate.candidate_id}`);
        allCandIds.add(item.candidate.candidate_id);

        for (const evtId of item.candidate.created_from_event_ids) {
          assert.ok(!allEvtIds.has(evtId), `Duplicate event_id: ${evtId}`);
          allEvtIds.add(evtId);
        }
      }
    }
  });

  // Tests that datasets can be written to JSONL files and read back.
  it('writes datasets to JSONL files and reads them successfully', async () => {
    const tempDir = join(tmpdir(), `datasets_${randomUUID()}`);
    try {
      const originalSplits = generateDatasetSplits();
      await persistDatasetSplits(tempDir, originalSplits);

      const loadedTrain = await loadDatasetSplit(tempDir, 'train');
      const loadedDev = await loadDatasetSplit(tempDir, 'development');
      const loadedTest = await loadDatasetSplit(tempDir, 'test');

      assert.strictEqual(loadedTrain.length, 30);
      assert.strictEqual(loadedDev.length, 10);
      assert.strictEqual(loadedTest.length, 20);

      assert.strictEqual(loadedTrain[0]?.candidate.candidate_id, originalSplits.train[0]?.candidate.candidate_id);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Learning Module: Offline Training & Read-Only Inference', () => {
  // Tests the training loop, test leak protection and read-only inference.
  it('runs the training loop, blocks test leakage and works read-only at inference', async () => {
    const tempPolicyFile = join(tmpdir(), `policy_${randomUUID()}.json`);
    try {
      const storage = new PolicyStorageManager(tempPolicyFile);
      const splits = generateDatasetSplits();

      // 1. Safety check: must throw if test data leaks into the training list.
      const leakedTrain: LabeledCandidate[] = [...splits.train, splits.test[0]!];
      await assert.rejects(
        async () => trainBanditPolicy(leakedTrain, splits.development, storage),
        /SAFETY VIOLATION/,
      );

      // 2. Valid training loop.
      const result = await trainBanditPolicy(splits.train, splits.development, storage, {
        episodes: 5,
      });

      assert.strictEqual(result.trainedPolicy.trained, true);
      assert.strictEqual(result.trainedPolicy.training_examples, 30);
      assert.strictEqual(result.trainedPolicy.development_examples, 10);
      assert.ok(result.developmentScore > 0, 'Development score must be positive');

      // 3. Inference: read-only policy loading and decision making.
      const inference = new PolicyInference(storage);
      await inference.load();
      const loadedState = inference.getPolicyState();
      assert.strictEqual(loadedState.trained, true);

      // At inference, an important chest candidate must get an ask_confirmation decision.
      const testChestCand = splits.test.find(
        (t) => t.candidate.features.contains_chest && t.importance_label === 'important',
      )!.candidate;
      const decision = inference.decide(testChestCand);
      assert.strictEqual(decision, 'ask_confirmation');

      // At inference, a direct approval phrase must always return ask_confirmation.
      const directApproved = createDummyCandidate({ summary: 'remember this, we will come back here' });
      assert.strictEqual(inference.decide(directApproved), 'ask_confirmation');
    } finally {
      await rm(tempPolicyFile, { force: true });
    }
  });
});
