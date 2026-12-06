/**
 * thesis-improvements.test.ts - Regression tests for scientific isolation, LinUCB bandit,
 * temporal S3 depletion, rich 2-hop benchmark, adversarial guards and dashboard telemetry.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { AppConfig, ExperimentConfig } from '../../src/config/schema.js';
import { dashboard } from '../../src/dashboard/server.js';
import type { Entity, EntityId, EventId, Relation, RelationId } from '../../src/domain/types.js';
import {
  MemoryRunner,
  createRichThesisSnapshot,
  getThesisAnswerKeys,
  getThesisScenarioDefinitions,
  runAdversarialGuardSuite,
} from '../../src/experiments/index.js';
import {
  ContextualBandit,
  FixedPolicy,
  LinearContextualBandit,
  PolicyInference,
  SimulatedPlayer,
  generateDatasetSplits,
  trainLinearBanditPolicy,
} from '../../src/learning/index.js';
import {
  GraphStore,
  MemoryStoreManager,
  formatEntitySummary,
  retrieveM1Entities,
  retrieveM2Graph,
  traverseGraph,
} from '../../src/memory/index.js';
import { PolicyStorageManager } from '../../src/storage/read-only-policy.js';

const TEST_APP_CONFIG: AppConfig = {
  schema_version: '1.0',
  minecraft: {
    host: '127.0.0.1',
    port: 25565,
    bot_username: 'MemoryCompanion',
    player_username: 'HyperionMert',
    version: '1.20.1',
    auth: 'offline',
  },
  google_ai: {
    api_key: 'test-key',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    chat_model: 'gemini-3.5-flash-lite',
    embedding_model: 'gemini-embedding-2',
    request_timeout_ms: 15000,
  },
  observation: { max_distance_blocks: 16, require_line_of_sight: true },
  skills: { timeout_ms: 30000, max_replans: 2 },
  memory_mode: 'M2',
  pretest_settings_frozen: false,
};

const TEST_EXP_CONFIG: ExperimentConfig = {
  schema_version: '1.0',
  random_seed: 22011645,
  memory_comparison: {
    methods: ['M0', 'M1', 'M2'],
    scenarios: ['S1', 'S2', 'S3', 'S4'],
    repetitions: 3,
    planned_evaluations: 36,
    recent_messages: 6,
    shared_memory_budget_tokens: 700,
    shared_verified_snapshot: true,
    shared_embedding_model: true,
    shared_update_rules: true,
    graph: { seed_top_k: 3, max_hops: 2, max_candidate_relations: 20 },
  },
  feedback_comparison: {
    methods: ['F0', 'F1'],
    separate_from_memory_comparison: true,
    dataset_target: { train: 30, development: 10, test: 20 },
    update_policy_during_test: false,
    requires_frozen_policy: true,
  },
};

describe('Thesis Scientific & Memory Fixes', () => {
  it('formatEntitySummary exposes entity_id, status and timestamp', () => {
    const ent: Entity = {
      entity_id: 'ent_iron_9' as EntityId,
      type: 'resource',
      name: 'West Iron Vein',
      world_id: 'w1',
      dimension: 'overworld',
      position: { x: -48, y: 54, z: 18 },
      evidence_ids: ['evt_1' as EventId],
      source: 'bot_observation',
      observed_at: '2026-11-10T10:00:00+03:00',
      status: 'depleted',
      updated_at: '2026-11-15T14:20:00+03:00',
    };
    const text = formatEntitySummary(ent);
    assert.ok(text.includes('ent_iron_9'));
    assert.ok(text.includes('Status: depleted'));
    assert.ok(text.includes('2026-11-15T14:20:00+03:00'));
  });

  it('traverseGraph skips relations without evidence_ids', () => {
    const e1: Entity = {
      entity_id: 'ent_a' as EntityId,
      type: 'place',
      name: 'A',
      world_id: 'w1',
      dimension: 'overworld',
      position: { x: 0, y: 64, z: 0 },
      evidence_ids: ['evt_a' as EventId],
      source: 'player_statement',
      observed_at: '2026-11-10T10:00:00+03:00',
    };
    const e2: Entity = { ...e1, entity_id: 'ent_b' as EntityId, name: 'B' };
    const noEvRel: Relation = {
      relation_id: 'rel_no_ev' as RelationId,
      from_entity_id: 'ent_a' as EntityId,
      to_entity_id: 'ent_b' as EntityId,
      type: 'near',
      valid: true,
      evidence_ids: [],
      source: 'bot_observation',
      observed_at: '2026-11-10T10:00:00+03:00',
    };
    const graph = new GraphStore([e1, e2], [noEvRel]);
    const res = traverseGraph(graph, ['ent_a' as EntityId], 2);
    assert.equal(res.traversedRelations.length, 0);
    assert.equal(res.visitedEntities.length, 1);
  });

  it('retrieveM2Graph hop-interleaved packing preserves relations under a tight 250-token budget', () => {
    const rich = createRichThesisSnapshot();
    const graph = new GraphStore(rich.entities, rich.relations);
    const s2Query = getThesisScenarioDefinitions().S2.question.queryEmbedding;
    const res = retrieveM2Graph(s2Query, graph, rich.offlineEmbeddings, 3, 2, 250);
    assert.ok(res.totalTokens <= 250, `Expected <= 250 tokens, got ${res.totalTokens}`);
    assert.ok(res.traversedRelations.length > 0, 'Relations must not be starved by entities under tight budget');
  });

  it('MemoryStoreManager supports S3 temporal status updates and persistent embedding cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'thesis-store-'));
    try {
      const store = new MemoryStoreManager(dir);
      const committed = await store.commitApprovedCandidate({
        schema_version: '1.0',
        candidate_id: `cand_${randomUUID()}`,
        created_from_event_ids: ['evt_init_1' as EventId],
        candidate_type: 'resource_location',
        summary: 'Iron Vein',
        features: {
          candidate_type: 'resource_location',
          explicit_memory_request: false,
          player_named_location: false,
          task_relevance: true,
          contains_resource: true,
          contains_chest: false,
          novelty: 'high',
          similar_record_exists: false,
        },
        policy_action: 'direct_approve',
        status: 'approved',
        position: { x: -48, y: 54, z: 18 },
      });

      const updated = await store.updateEntityStatus(
        committed.entity.entity_id,
        'depleted',
        'evt_reobserve_2' as EventId,
      );
      assert.ok(updated);
      assert.equal(updated.status, 'depleted');
      assert.ok(updated.evidence_ids.includes('evt_reobserve_2' as EventId));

      const cache = new Map<string, Float32Array>([[committed.entity.entity_id, new Float32Array([0.1, 0.2, 0.3])]]);
      await store.saveEmbeddingsCache(cache);
      const loaded = await store.loadEmbeddingsCache();
      assert.equal(loaded.get(committed.entity.entity_id)?.length, 3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Thesis F0 vs F1-LinUCB Learning Fixes', () => {
  it('ContextualBandit greedy inference does not pollute Q-table with unseen contexts', () => {
    const bandit = new ContextualBandit();
    const unseen = generateDatasetSplits().test[0]!.candidate;
    const action = bandit.selectAction(unseen, false);
    assert.equal(action, 'ask_confirmation');
    assert.equal(Object.keys(bandit.exportContexts()).length, 0);
  });

  it('LinearContextualBandit (LinUCB) generalizes on unseen test items and outperforms FixedPolicy (F0)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'linucb-'));
    try {
      const policyPath = join(dir, 'policy.json');
      const storage = new PolicyStorageManager(policyPath);
      const splits = generateDatasetSplits();
      const trainRes = await trainLinearBanditPolicy(splits.train, splits.development, storage, {
        episodes: 10,
        freeze: true,
      });
      assert.equal(trainRes.trainedPolicy.frozen, true);
      assert.equal(trainRes.episodeRewards.length, 10);

      const inf = new PolicyInference(storage);
      await inf.load();
      const f0 = new FixedPolicy();
      const player = new SimulatedPlayer();

      let f0Reward = 0;
      let linReward = 0;
      for (const item of splits.test) {
        f0Reward += player.evaluateCandidate(item.candidate, f0.decide(item.candidate), item.importance_label, 'test', 'F0').simulated_reward;
        linReward += player.evaluateCandidate(item.candidate, inf.decide(item.candidate), item.importance_label, 'test', 'F1-LinUCB').simulated_reward;
      }
      assert.ok(linReward > f0Reward, `Expected LinUCB reward (${linReward}) > F0 reward (${f0Reward})`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('SimulatedPlayer supports deterministic approval-fatigue noise injection', () => {
    const cand = generateDatasetSplits().train[0]!.candidate;
    const p1 = new SimulatedPlayer(undefined, 0.5, 42);
    const p2 = new SimulatedPlayer(undefined, 0.5, 42);
    const seq1 = Array.from({ length: 10 }, () => p1.evaluateCandidate(cand, 'ask_confirmation', 'important', 'train', 'v1').simulated_reward);
    const seq2 = Array.from({ length: 10 }, () => p2.evaluateCandidate(cand, 'ask_confirmation', 'important', 'train', 'v1').simulated_reward);
    assert.deepEqual(seq1, seq2);
    assert.ok(seq1.some((r) => r < 0), '50% noise should flip some important labels to negative reward');
  });
});

describe('Rich Thesis Benchmark & Adversarial Guard Suite', () => {
  it('rich snapshot forces M2 > M1 on S2 under 700-token budget and passes 10/10 adversarial guards', () => {
    const rich = createRichThesisSnapshot();
    assert.ok(rich.entities.length >= 20);
    assert.ok(rich.relations.length >= 25);

    const s2Query = getThesisScenarioDefinitions().S2.question.queryEmbedding;
    const m1 = retrieveM1Entities(s2Query, rich.entities, rich.offlineEmbeddings, 700);
    const graph = new GraphStore(rich.entities, rich.relations);
    const m2 = retrieveM2Graph(s2Query, graph, rich.offlineEmbeddings, 3, 2, 700);

    assert.equal(m1.retrievedEntities.some((e) => e.entity_id === 'ent_depot_b'), false);
    assert.equal(m2.graphEntities.some((e) => e.entity_id === 'ent_depot_b'), true);

    const adv = runAdversarialGuardSuite(TEST_APP_CONFIG);
    assert.equal(adv.passed, adv.total);
    assert.equal(adv.total, 10);
  });

  it('MemoryRunner uses answer-key evaluation so M0 S2 abstention does not score 1.0 accuracy', async () => {
    const tempMetrics = join(tmpdir(), `runner_eval_${randomUUID()}.jsonl`);
    try {
      const runner = new MemoryRunner({
        experimentConfig: TEST_EXP_CONFIG,
        metricsPath: tempMetrics,
        scenarioDefinitions: getThesisScenarioDefinitions(),
        answerKeys: getThesisAnswerKeys(),
      });
      const m0s2 = await runner.runSingleExperiment({
        runId: 'memory_0001',
        memoryMode: 'M0',
        scenario: 'S2',
        repetition: 1,
        plannedEvaluations: 36,
        recentMessages: 6,
        sharedMemoryBudgetTokens: 700,
        sharedVerifiedSnapshot: true,
        sharedEmbeddingModel: true,
        sharedUpdateRules: true,
        graphSeedTopK: 3,
        graphMaxHops: 2,
        graphMaxCandidateRelations: 20,
      });
      assert.ok(Number(m0s2.metrics['inferenceAccuracy']) < 1, 'M0 S2 must not get 1.0 accuracy');
    } finally {
      await rm(tempMetrics, { force: true });
    }
  });

  it('DashboardServer accepts graph, LoS radar, retrieval comparison and bandit telemetry', () => {
    dashboard.updateGraph({
      entities: [{ entity_id: 'ent_1', type: 'place', name: 'Camp', position: { x: 0, y: 64, z: 0 }, status: 'active' }],
      relations: [],
      highlightedSeedIds: ['ent_1'],
      highlightedGraphIds: ['ent_1'],
      highlightedRelationIds: [],
    });
    dashboard.updateLosRadar({
      botPos: { x: 0, y: 64, z: 0 },
      maxDistance: 16,
      visibleBlocks: [{ name: 'oak_log', x: 3, y: 64, z: 2 }],
      hiddenBlocks: [{ name: 'diamond_ore', x: 5, y: 60, z: 4 }],
    });
    dashboard.updateRetrievalComparison({
      query: 'Where is camp?',
      activeMode: 'M2',
      budgetTokens: 700,
      m0: { tokens: 15, preview: 'recent' },
      m1: { tokens: 50, entityCount: 1, preview: 'camp' },
      m2: { tokens: 80, entityCount: 1, relationCount: 0, preview: 'camp' },
    });
    dashboard.addBanditDecision({
      candidateSummary: 'Camp',
      candidateType: 'named_place',
      algorithm: 'linear_contextual_bandit_linucb',
      action: 'ask_confirmation',
      qAsk: 0.92,
      qSkip: -0.71,
      features: { player_named_location: true },
      cumulativeReward: 1.0,
    });
    assert.ok(LinearContextualBandit);
  });
});
