// Deterministic scenario test of the allowed skills.
// Input: fixed scenario configuration, stub world adapter and a pre-built
//        list of agent response steps.
// Output: verifies that two runs produce identical results and that each step has
//        the expected status (verified_success or failed).
// Role: proves that the follow_player, go_to, collect_oak, deposit and stop skills
//      run reproducibly, including the confirmation rules.

import assert from 'node:assert/strict';
import test from 'node:test';
import { BotLifecycleManager } from '../../src/bot/lifecycle.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Entity, EntityId, Position } from '../../src/domain/types.js';
import type { AgentResponse } from '../../src/llm/response-schema.js';
import { OAK_LOG_ITEM_NAME } from '../../src/skills/collect-oak.js';
import type { ChestSession, SkillResult, SkillWorldAdapter } from '../../src/skills/contracts.js';
import { CompanionSkillExecutor } from '../../src/skills/executor.js';

// Scenario configuration that stays fixed during the test.
const scenarioConfig: AppConfig = {
  schema_version: '1.0',
  minecraft: {
    host: '127.0.0.1',
    port: 25565,
    bot_username: 'CompanionBot',
    player_username: 'Steve',
    version: '1.20.4',
    auth: 'offline',
  },
  google_ai: {
    api_key: 'test-key',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    chat_model: 'gemini-2.5-flash',
    embedding_model: 'gemini-embedding-2',
    request_timeout_ms: 30000,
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

// Runs the skill flow over the stub world and steps and returns the results.
async function runDeterministicSkillScenario(): Promise<readonly SkillResult[]> {
  // Starting positions of the bot and the player.
  let botPosition: Position = { x: 0, y: 64, z: 0 };
  const playerPosition: Position = { x: 4, y: 64, z: 0 };
  // Confirmed entity map: oak grove and camp chest.
  const approvedEntities = new Map<EntityId, Entity>([
    [
      'ent_oak_grove',
      {
        entity_id: 'ent_oak_grove',
        type: 'resource',
        name: 'Oak Grove',
        world_id: 'world_s3',
        dimension: 'minecraft:overworld',
        position: { x: 10, y: 64, z: 4 },
        evidence_ids: ['evt_obs_1'],
        source: 'bot_observation',
        observed_at: '2026-10-20T12:00:00+03:00',
      },
    ],
    [
      'ent_camp_chest',
      {
        entity_id: 'ent_camp_chest',
        type: 'chest',
        name: 'Camp Chest',
        world_id: 'world_s3',
        dimension: 'minecraft:overworld',
        position: { x: 2, y: 64, z: 2 },
        evidence_ids: ['evt_obs_2'],
        source: 'player_statement',
        observed_at: '2026-10-20T12:01:00+03:00',
      },
    ],
  ]);

  // Oak logs visible at the start.
  let visibleLogs: Position[] = [
    { x: 10, y: 64, z: 4 },
    { x: 11, y: 64, z: 4 },
    { x: 10, y: 65, z: 4 },
  ];
  let botOakCount = 0;
  let chestOakCount = 0;

  // Stub world adapter that does not touch the real game.
  const world: SkillWorldAdapter = {
    getBotState: () => ({
      world_id: 'world_s3',
      dimension: 'minecraft:overworld',
      position: botPosition,
    }),
    getAuthorizedPlayerState: () => ({
      username: 'Steve',
      world_id: 'world_s3',
      dimension: 'minecraft:overworld',
      position: playerPosition,
      visible: true,
    }),
    resolveApprovedEntity: (id) => approvedEntities.get(id),
    moveToPosition: async (target) => {
      botPosition = { x: target.x - 1, y: target.y, z: target.z };
    },
    followPlayerStep: async (target) => {
      botPosition = { x: target.x - 1, y: target.y, z: target.z };
    },
    findVisibleOakLogs: () => visibleLogs,
    // Simulates log mining and increments the bot counter.
    mineAndCollectOakLog: async (blockPos) => {
      visibleLogs = visibleLogs.filter(
        (p) => p.x !== blockPos.x || p.y !== blockPos.y || p.z !== blockPos.z,
      );
      botOakCount += 1;
    },
    getInventoryItemCount: (name) => (name === OAK_LOG_ITEM_NAME ? botOakCount : 0),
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
    // Simulates a chest session; deposit moves items from the inventory to the chest.
    openChestSession: async (): Promise<ChestSession> => ({
      getChestItemCount: (name) => (name === OAK_LOG_ITEM_NAME ? chestOakCount : 0),
      depositItems: async (_name, count) => {
        const moved = Math.min(botOakCount, count);
        botOakCount -= moved;
        chestOakCount += moved;
        return moved;
      },
      close: async () => {},
    }),
    clearPathfinderGoal: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    closeActiveContainer: async () => {},
  };

  // The bot lifecycle and skill executor are set up over the stub world.
  const lifecycle = new BotLifecycleManager(scenarioConfig);
  const executor = new CompanionSkillExecutor(world);
  // The six agent response steps followed by the scenario.
  const steps: AgentResponse[] = [
    {
      reply: 'Following you.',
      evidence_ids: ['evt_obs_1'],
      action: 'follow_player',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
    {
      reply: 'Unconfirmed target attempt.',
      evidence_ids: ['evt_obs_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_unapproved_cave' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
    {
      reply: 'Going to the confirmed oak grove.',
      evidence_ids: ['evt_obs_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_oak_grove' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
    {
      reply: 'Collecting 3 oak logs.',
      evidence_ids: ['evt_obs_1'],
      action: 'collect_oak',
      action_args: { count: 3 },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
    {
      reply: 'Depositing the collected oak into the camp chest.',
      evidence_ids: ['evt_obs_2'],
      action: 'deposit',
      action_args: { chest_entity_id: 'ent_camp_chest' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
    {
      reply: 'Stopping.',
      evidence_ids: [],
      action: 'stop',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'None' },
    },
  ];

  const results: SkillResult[] = [];
  // Create and run a new skill context for each step.
  for (const step of steps) {
    const ctx = lifecycle.createSkillContext(1000, true);
    results.push(await executor.execute(step, ctx));
  }
  lifecycle.cancelActiveSkill();
  return results;
}

// Runs the skill flow twice and verifies that the results are identical.
test('Reproducible skill scenario: follow, unconfirmed go_to rejection, confirmed go_to, oak collection, chest deposit and stop', async () => {
  const run1 = await runDeterministicSkillScenario();
  const run2 = await runDeterministicSkillScenario();

  // The same scenario must produce the same result sequence.
  assert.deepEqual(run1, run2);
  // Check the expected status of each step.
  assert.equal(run1[0]?.status, 'verified_success'); // follow_player
  assert.equal(run1[1]?.status, 'failed'); // unconfirmed go_to must be rejected
  assert.equal(run1[2]?.status, 'verified_success'); // confirmed go_to
  assert.equal(run1[3]?.status, 'verified_success'); // collect_oak (3 logs)
  assert.equal(run1[4]?.status, 'verified_success'); // deposit (chest increase verified)
  assert.equal(run1[5]?.status, 'verified_success'); // stop
});
