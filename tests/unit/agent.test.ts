/**
 * agent.test.ts - Agent safety guards and orchestrator integration tests.
 *
 * This file tests the src/agent/guards.ts and src/agent/orchestrator.ts modules:
 *   - evaluateAgentGuards: rejection of fabricated evidence ids and of cases without a player go request.
 *   - Preventing direct_approve without an explicit remember phrase.
 *   - CompanionOrchestrator: unauthorized player block, priority stop command and confirmed go_to flow.
 */

import assert from 'node:assert/strict';
import test, { describe, it } from 'node:test';
import {
  CompanionOrchestrator,
  evaluateAgentGuards,
  hasDirectMemoryApproval,
  hasPlayerNavigationIntent,
} from '../../src/agent/index.js';
import { UnauthorizedPlayerError } from '../../src/bot/owner.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { CandidateId, Entity, EntityId, EventId, MemoryCandidate } from '../../src/domain/types.js';
import type { SkillExecutor, SkillWorldAdapter } from '../../src/skills/contracts.js';

// Sample configuration object for the tests.
const TEST_CONFIG: AppConfig = {
  schema_version: '1.0',
  minecraft: {
    host: '127.0.0.1',
    port: 25565,
    bot_username: 'CompanionBot',
    player_username: 'AuthorizedExplorer',
    version: '1.20.4',
    auth: 'offline',
  },
  google_ai: {
    api_key: 'test-key',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    chat_model: 'gemini-2.5-flash',
    embedding_model: 'gemini-embedding-2',
    request_timeout_ms: 5000,
  },
  observation: {
    max_distance_blocks: 16,
    require_line_of_sight: true,
  },
  skills: {
    timeout_ms: 5000,
    max_replans: 2,
  },
  memory_mode: 'M2',
  pretest_settings_frozen: false,
};

// Helper that builds a fake world adapter for the tests.
function createFakeWorld(approvedEntities: ReadonlyMap<EntityId, Entity>): SkillWorldAdapter {
  return {
    getBotState: () => ({
      world_id: 'world_test',
      dimension: 'overworld',
      position: { x: 0, y: 64, z: 0 },
    }),
    getAuthorizedPlayerState: () => ({
      username: 'AuthorizedExplorer',
      world_id: 'world_test',
      dimension: 'overworld',
      position: { x: 2, y: 64, z: 2 },
      visible: true,
    }),
    resolveApprovedEntity: (id) => approvedEntities.get(id),
    moveToPosition: async () => {},
    followPlayerStep: async () => {},
    findVisibleOakLogs: () => [{ x: 3, y: 64, z: 3 }],
    mineAndCollectOakLog: async () => {},
    getInventoryItemCount: () => 3,
    isKnownItem: () => true,
    craftItem: async () => {},
    canSmelt: () => true,
    smeltItem: async () => {},
    isKnownBlock: () => true,
    findAndGoTo: async () => ({ name: 'cave', position: { x: 0, y: 60, z: 0 }, distance: 1 }),
    lookAtTarget: async () => 'you',
    approachTarget: async () => ({ name: 'chest', position: { x: 0, y: 64, z: 0 }, distance: 1 }),
    equipAllArmor: async () => ['iron_helmet'],
    unequipSlots: async () => ['iron_helmet'],
    transferWithChest: async () => ({ total: 1, summary: '1 oak_log', chest: { x: 0, y: 64, z: 0 } }),
    placeBlock: async () => ({ x: 0, y: 64, z: 0 }),
    eatFood: async () => ({ item: 'bread', foodBefore: 10, foodAfter: 15 }),
    mineBlocks: async (_b: string, c: number) => c,
    isKnownEntityType: () => true,
    attackMobs: async (_t: string, c: number) => ({ killed: c, pickedUp: 0 }),
    sleepInBed: async () => ({ x: 0, y: 64, z: 0 }),
    wakeUp: async () => {},
    equipItem: async () => 'hand' as const,
    giveItemToPlayer: async () => ({ total: 1, summary: '1 bread' }),
    useTargetBlock: async () => ({ block: 'oak_door', position: { x: 0, y: 64, z: 0 }, change: 'opened' }),
    farmCrops: async (_m: 'harvest' | 'plant', _c: string, n: number) => ({ done: n, extra: 0 }),
    fishItems: async (c: number) => ({ caught: c, summary: `${c} cod` }),
    buildStructure: async () => ({ placed: 1, required: 1 }),
    pickupNearbyItems: async () => ({ total: 1, summary: '1 oak_log' }),
    setBackgroundBehavior: (_b: string, e: boolean) => e,
    isInventoryFull: () => false,
    openChestSession: async () => ({
      getChestItemCount: () => 0,
      depositItems: async (_name, count) => count,
      close: async () => {},
    }),
    clearPathfinderGoal: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    closeActiveContainer: async () => {},
  };
}

describe('Agent Module: Guards (evaluateAgentGuards)', () => {
  const sampleEntity: Entity = {
    entity_id: 'ent_oak_grove' as EntityId,
    type: 'resource',
    name: 'North Oak Grove',
    world_id: 'world_test',
    dimension: 'overworld',
    position: { x: 24, y: 65, z: -32 },
    evidence_ids: ['evt_obs_01' as EventId],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00+03:00',
  };

  // Blocks go_to on fabricated evidence ids and on messages without navigation intent.
  it('rejects unretrieved (fabricated) evidence ids and unconfirmed go_to calls', () => {
    const approvedMap = new Map<EntityId, Entity>([[sampleEntity.entity_id, sampleEntity]]);
    const retrievedSet = new Set<EventId>(['evt_obs_01' as EventId]);

    const hallucinatedEvidence = {
      reply: 'Going to the north grove.',
      evidence_ids: ['evt_fake_999'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_oak_grove' },
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'test',
      },
    };

    const res1 = evaluateAgentGuards(hallucinatedEvidence, {
      config: TEST_CONFIG,
      memoryMode: 'M2',
      playerName: 'AuthorizedExplorer',
      playerMessage: 'Go to North Oak Grove.',
      retrievedEvidenceIds: retrievedSet,
      approvedEntities: approvedMap,
      pendingCandidates: new Map(),
    });
    assert.strictEqual(res1.allowed, false);
    assert.ok(res1.violations.some((v) => v.includes('evt_fake_999')));

    // go_to must be rejected for a message without a navigation request.
    const validEvidenceButNoNavIntent = {
      ...hallucinatedEvidence,
      evidence_ids: ['evt_obs_01'],
    };
    const res2 = evaluateAgentGuards(validEvidenceButNoNavIntent, {
      config: TEST_CONFIG,
      memoryMode: 'M2',
      playerName: 'AuthorizedExplorer',
      playerMessage: 'Where is North Oak Grove?',
      retrievedEvidenceIds: retrievedSet,
      approvedEntities: approvedMap,
      pendingCandidates: new Map(),
    });
    assert.strictEqual(res2.allowed, false);
    assert.ok(res2.violations.some((v) => v.includes('without an explicit navigation request')));
  });

  // Prevents the model from deciding direct_approve without a direct player approval phrase.
  it('rejects a direct_approve decision without an explicit remember phrase', () => {
    const candidateId = 'cand_test_1' as CandidateId;
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: candidateId,
      created_from_event_ids: ['evt_msg_1' as EventId],
      candidate_type: 'named_place',
      summary: 'There is a camp here',
      features: {
        candidate_type: 'named_place',
        explicit_memory_request: false,
        player_named_location: true,
        task_relevance: true,
        contains_resource: false,
        contains_chest: false,
        novelty: 'high',
        similar_record_exists: false,
      },
      policy_action: 'ask_confirmation',
      status: 'pending',
    };

    const illegalDirectApprove = {
      reply: 'Saved it directly.',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: candidateId,
        decision: 'direct_approve',
        requires_confirmation: false,
        reason: 'Unauthorized direct approval attempt',
      },
    };

    const check = evaluateAgentGuards(illegalDirectApprove, {
      config: TEST_CONFIG,
      memoryMode: 'M1',
      playerName: 'AuthorizedExplorer',
      playerMessage: 'There is a camp here',
      retrievedEvidenceIds: new Set(),
      approvedEntities: new Map(),
      pendingCandidates: new Map([[candidateId, candidate]]),
    });

    assert.strictEqual(check.allowed, false);
    assert.ok(check.violations.some((v) => v.includes('direct_approve')));
    assert.strictEqual(hasDirectMemoryApproval('Remember this please'), true);
    assert.strictEqual(hasPlayerNavigationIntent('Please, let us go there'), true);
  });
});

describe('Agent Module: CompanionOrchestrator End-to-End Flow', () => {
  // Tests the orchestrator end-to-end flow, authorization check and stop priority.
  it('rejects an unauthorized player, handles stop with priority and runs the confirmed go_to flow', async () => {
    const approvedEntity: Entity = {
      entity_id: 'ent_north_oak' as EntityId,
      type: 'resource',
      name: 'North Oak Grove',
      world_id: 'world_test',
      dimension: 'overworld',
      position: { x: 24, y: 65, z: -32 },
      evidence_ids: ['evt_obs_oak_02' as EventId],
      source: 'bot_observation',
      observed_at: '2026-10-20T12:00:00+03:00',
    };

    const entitiesMap = new Map<EntityId, Entity>([[approvedEntity.entity_id, approvedEntity]]);
    const world = createFakeWorld(entitiesMap);

    let stopCalled = false;
    let lastExecutedAction = 'none';
    const executor: SkillExecutor = {
      execute: async (resp) => {
        lastExecutedAction = resp.action;
        return { status: 'verified_success', message: `Executed ${resp.action}` };
      },
      stop: async () => {
        stopCalled = true;
      },
    };

    const orchestrator = new CompanionOrchestrator({
      config: TEST_CONFIG,
      world,
      skillExecutor: executor,
      initialSnapshot: {
        entities: [approvedEntity],
        relations: [],
        embeddings: new Map([['ent_north_oak', new Float32Array([1, 0, 0, 0])]]),
      },
      model: {
        embedText: async () => new Float32Array([1, 0, 0, 0]),
        generateResponse: async ({ retrievedEvidenceIds }) => ({
          reply: 'Going to North Oak Grove.',
          evidence_ids: [...retrievedEvidenceIds],
          action: 'go_to',
          action_args: { target_entity_id: 'ent_north_oak' },
          memory_decision: {
            candidate_id: null,
            decision: 'none',
            requires_confirmation: false,
            reason: 'Verified target.',
          },
        }),
      },
    });

    // 1. Unauthorized player rejection.
    await assert.rejects(
      () => orchestrator.handlePlayerMessage('GrieferUser', 'Go to North Oak Grove'),
      UnauthorizedPlayerError,
    );

    // 2. Request to go to a verified target.
    const turn1 = await orchestrator.handlePlayerMessage(
      'AuthorizedExplorer',
      'Go to North Oak Grove',
    );
    assert.strictEqual(turn1.status, 'executed');
    assert.strictEqual(lastExecutedAction, 'go_to');
    assert.strictEqual(turn1.skillResult?.status, 'verified_success');

    // 3. Priority stop command.
    const turnStop = await orchestrator.handlePlayerMessage('AuthorizedExplorer', 'stop');
    assert.strictEqual(turnStop.status, 'stopped');
    assert.strictEqual(stopCalled, true);
  });
});
