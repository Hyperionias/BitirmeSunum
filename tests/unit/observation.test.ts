/**
 * observation.test.ts
 *
 * This file tests the visibility and block observation behavior of the observation layer.
 * Covered modules:
 *   - src/observation/visibility.js (isTargetVisible): verifies whether a target is visible
 *     based on distance and line of sight.
 *   - src/observation/observer.js (WorldObserver): produces evidence-backed events for visible
 *     blocks; drops duplicate scans and blocks behind walls.
 * These tests guarantee that the bot only uses data marked as visible.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isTargetVisible } from '../../src/observation/visibility.js';
import { WorldObserver } from '../../src/observation/observer.js';
import type { SkillWorldAdapter } from '../../src/skills/contracts.js';

// Within 16 blocks and with clear line of sight the target counts as visible.
test('isTargetVisible: returns true within 16 blocks and clear line of sight', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 10, y: 64, z: 0 }, 16, true);
  assert.equal(result.visible, true);
  assert.ok(result.distance <= 16);
});

// When the distance limit is exceeded the target is rejected with a distance reason.
test('isTargetVisible: rejects a target beyond 16 blocks', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 20, y: 64, z: 0 }, 16, true);
  assert.equal(result.visible, false);
  assert.match(result.reason ?? '', /Distance limit exceeded/);
});

// If line of sight is blocked (behind a wall) the target is rejected with an obstruction reason.
test('isTargetVisible: rejects when line of sight is blocked (behind a wall)', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 5, y: 64, z: 0 }, 16, false);
  assert.equal(result.visible, false);
  assert.match(result.reason ?? '', /Line of sight blocked/);
});

// WorldObserver produces an evidence-backed event for a visible block; a rescan produces no duplicate.
test('WorldObserver: produces evidence-backed events for visible blocks and drops duplicates', () => {
  // Mock implementation of the SkillWorldAdapter interface; provides the methods needed for the test.
  const mockWorld: SkillWorldAdapter = {
    getBotState: () => ({ world_id: 'w1', dimension: 'overworld', position: { x: 0, y: 64, z: 0 } }),
    getAuthorizedPlayerState: () => null,
    resolveApprovedEntity: () => undefined,
    moveToPosition: async () => {},
    followPlayerStep: async () => {},
    findVisibleOakLogs: () => [],
    mineAndCollectOakLog: async () => {},
    getInventoryItemCount: () => 0,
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
    openChestSession: async () => ({ getChestItemCount: () => 0, depositItems: async () => 0, close: async () => {} }),
    clearPathfinderGoal: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    closeActiveContainer: async () => {},
  };

  const observer = new WorldObserver(mockWorld, 16);

  // 1. Visible block -> an event must be produced
  const evt1 = observer.observeBlock({
    position: { x: 4, y: 64, z: 0 },
    block_type: 'minecraft:diamond_ore',
    has_line_of_sight: true,
  });
  assert.ok(evt1);
  assert.equal(evt1.schema_version, '1.0');
  assert.ok(evt1.event_id.startsWith('evt_'));
  assert.equal(evt1.evidence.line_of_sight, true);

  // 2. Rescanning the same block must not produce a duplicate record
  const evtRepeat = observer.observeBlock({
    position: { x: 4, y: 64, z: 0 },
    block_type: 'minecraft:diamond_ore',
    has_line_of_sight: true,
  });
  assert.equal(evtRepeat, null);

  // 3. A block behind a wall must be filtered out
  const evtHidden = observer.observeBlock({
    position: { x: 6, y: 64, z: 0 },
    block_type: 'minecraft:gold_ore',
    has_line_of_sight: false,
  });
  assert.equal(evtHidden, null);
});
