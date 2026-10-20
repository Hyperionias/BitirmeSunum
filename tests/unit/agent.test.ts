/**
 * agent.test.ts - Ajan guvenlik denetimleri ve orkestrator entegrasyon testleri.
 *
 * Bu dosya src/agent/guards.ts ve src/agent/orchestrator.ts modullerini test eder:
 *   - evaluateAgentGuards: Uydurma dayanak kimliklerinin ve oyuncu gitme istegi olmayan durumlarin reddi.
 *   - Acik hatirlama ifadesi olmadan direct_approve yapilmasinin engellenmesi.
 *   - CompanionOrchestrator: Yetkisiz oyuncu engeli, oncelikli stop komutu ve onayli go_to akisi.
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

// Testler icin ornek yapilandirma nesnesi.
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
  ollama: {
    base_url: 'http://127.0.0.1:11434',
    chat_model: 'qwen2.5-coder:14b',
    embedding_model: 'nomic-embed-text',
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

// Testler icin sahte dunya bagdastiricisi olusturan yardimci fonksiyon.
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
    name: 'Kuzey Meşe Koruluğu',
    world_id: 'world_test',
    dimension: 'overworld',
    position: { x: 24, y: 65, z: -32 },
    evidence_ids: ['evt_obs_01' as EventId],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00+03:00',
  };

  // Uydurma dayanak kimlikleri ve navigasyon niyeti tasimayan iletilerde go_to eylemini engeller.
  it('getirilmemiş (uydurma) dayanak kimliklerini ve onaysız go_to çağrılarını reddeder', () => {
    const approvedMap = new Map<EntityId, Entity>([[sampleEntity.entity_id, sampleEntity]]);
    const retrievedSet = new Set<EventId>(['evt_obs_01' as EventId]);

    const hallucinatedEvidence = {
      reply: 'Kuzey koruluğuna gidiyorum.',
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
      playerMessage: 'Kuzey Meşe Koruluğuna git.',
      retrievedEvidenceIds: retrievedSet,
      approvedEntities: approvedMap,
      pendingCandidates: new Map(),
    });
    assert.strictEqual(res1.allowed, false);
    assert.ok(res1.violations.some((v) => v.includes('evt_fake_999')));

    // Navigasyon istegi olmayan mesajda go_to reddedilmeli.
    const validEvidenceButNoNavIntent = {
      ...hallucinatedEvidence,
      evidence_ids: ['evt_obs_01'],
    };
    const res2 = evaluateAgentGuards(validEvidenceButNoNavIntent, {
      config: TEST_CONFIG,
      memoryMode: 'M2',
      playerName: 'AuthorizedExplorer',
      playerMessage: 'Kuzey Meşe Koruluğu nerede?',
      retrievedEvidenceIds: retrievedSet,
      approvedEntities: approvedMap,
      pendingCandidates: new Map(),
    });
    assert.strictEqual(res2.allowed, false);
    assert.ok(res2.violations.some((v) => v.includes('gitme isteği olmadan')));
  });

  // Oyuncunun dogrudan onay ifadesi olmadan modelin direct_approve yapmasini engeller.
  it('açık hatırlama ifadesi olmadan direct_approve kararını reddeder', () => {
    const candidateId = 'cand_test_1' as CandidateId;
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: candidateId,
      created_from_event_ids: ['evt_msg_1' as EventId],
      candidate_type: 'named_place',
      summary: 'Burada bir kamp var',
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
      reply: 'Doğrudan kaydettim.',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: candidateId,
        decision: 'direct_approve',
        requires_confirmation: false,
        reason: 'Yetkisiz doğrudan onay denemesi',
      },
    };

    const check = evaluateAgentGuards(illegalDirectApprove, {
      config: TEST_CONFIG,
      memoryMode: 'M1',
      playerName: 'AuthorizedExplorer',
      playerMessage: 'Burada bir kamp var',
      retrievedEvidenceIds: new Set(),
      approvedEntities: new Map(),
      pendingCandidates: new Map([[candidateId, candidate]]),
    });

    assert.strictEqual(check.allowed, false);
    assert.ok(check.violations.some((v) => v.includes('direct_approve')));
    assert.strictEqual(hasDirectMemoryApproval('Bunu hatırla lütfen'), true);
    assert.strictEqual(hasPlayerNavigationIntent('Lütfen oraya gidelim'), true);
  });
});

describe('Agent Module: CompanionOrchestrator End-to-End Flow', () => {
  // Orkestratorun uctan uca akisini, yetki kontrolunu ve durdurma onceligini test eder.
  it('yetkisiz oyuncuyu reddeder, stop komutunu öncelikle işler ve onaylı go_to akışını yürütür', async () => {
    const approvedEntity: Entity = {
      entity_id: 'ent_north_oak' as EntityId,
      type: 'resource',
      name: 'Kuzey Meşe Koruluğu',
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
          reply: 'Kuzey Meşe Koruluğuna gidiyorum.',
          evidence_ids: [...retrievedEvidenceIds],
          action: 'go_to',
          action_args: { target_entity_id: 'ent_north_oak' },
          memory_decision: {
            candidate_id: null,
            decision: 'none',
            requires_confirmation: false,
            reason: 'Doğrulanmış hedef.',
          },
        }),
      },
    });

    // 1. Yetkisiz oyuncu reddi.
    await assert.rejects(
      () => orchestrator.handlePlayerMessage('GrieferUser', 'Kuzey Meşe Koruluğuna git'),
      UnauthorizedPlayerError,
    );

    // 2. Dogrulanmis hedefe gitme istegi.
    const turn1 = await orchestrator.handlePlayerMessage(
      'AuthorizedExplorer',
      'Kuzey Meşe Koruluğuna git',
    );
    assert.strictEqual(turn1.status, 'executed');
    assert.strictEqual(lastExecutedAction, 'go_to');
    assert.strictEqual(turn1.skillResult?.status, 'verified_success');

    // 3. Oncelikli stop komutu.
    const turnStop = await orchestrator.handlePlayerMessage('AuthorizedExplorer', 'dur');
    assert.strictEqual(turnStop.status, 'stopped');
    assert.strictEqual(stopCalled, true);
  });
});
