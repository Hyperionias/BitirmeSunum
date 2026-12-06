/**
 * skills.test.ts - Unit tests for the allowed skills and the executor.
 *
 * This file tests the modules under src/skills/:
 *   - StopSkill: resetting pathfinder, control states, digging and containers.
 *   - FollowPlayerSkill: following a visible player, stopping when out of view.
 *   - GoToSkill: confirmation and request checks, no invented coordinates, arrival distance verification.
 *   - CollectOakSkill: breaking visible tree blocks, verifying inventory increase, rejecting excessive counts.
 *   - DepositSkill: transfer to a confirmed chest, two-sided inventory/chest change verification.
 *   - CompanionSkillExecutor: timeout, abort signal and off-schema response handling.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entity, EntityId, Position } from '../../src/domain/types.js';
import type { AgentResponse } from '../../src/llm/response-schema.js';
import { CraftSkill } from '../../src/skills/craft.js';
import { SmeltSkill } from '../../src/skills/smelt.js';
import { MineBlockSkill } from '../../src/skills/mine-block.js';
import { EatSkill } from '../../src/skills/eat.js';
import { PlaceBlockSkill } from '../../src/skills/place-block.js';
import { UnequipSkill } from '../../src/skills/unequip.js';
import { ChestTransferSkill } from '../../src/skills/chest-transfer.js';
import { CollectOakSkill, OAK_LOG_ITEM_NAME } from '../../src/skills/collect-oak.js';
import type {
  BackgroundBehavior,
  ChestSession,
  EquipSlot,
  FarmCrop,
  SkillContext,
  SkillWorldAdapter,
} from '../../src/skills/contracts.js';
import { AttackSkill } from '../../src/skills/attack.js';
import { SleepSkill } from '../../src/skills/sleep.js';
import { EquipSkill, detectEquipSlot } from '../../src/skills/equip.js';
import { GiveItemSkill } from '../../src/skills/give-item.js';
import { UseBlockSkill } from '../../src/skills/use-block.js';
import { ApproachSkill } from '../../src/skills/approach.js';
import { LookAtSkill } from '../../src/skills/look-at.js';
import { FindSkill } from '../../src/skills/find.js';
import { FarmSkill } from '../../src/skills/farm.js';
import { FishSkill } from '../../src/skills/fish.js';
import { BuildSkill } from '../../src/skills/build.js';
import { PickupItemsSkill } from '../../src/skills/pickup-items.js';
import { SetBehaviorSkill } from '../../src/skills/set-behavior.js';
import {
  DepositSkill,
  selectNearestVisibleChest,
} from '../../src/skills/deposit.js';
import { CompanionSkillExecutor } from '../../src/skills/executor.js';
import { FollowPlayerSkill } from '../../src/skills/follow-player.js';
import { GoToSkill } from '../../src/skills/go-to.js';
import { StopSkill } from '../../src/skills/stop.js';

class FakeWorldAdapter implements SkillWorldAdapter {
  botWorldId = 'world_main';
  botDimension = 'minecraft:overworld';
  botPosition: Position = { x: 0, y: 64, z: 0 };

  playerState: {
    username: string;
    world_id: string;
    dimension: string;
    position: Position;
    visible: boolean;
  } | null = {
    username: 'Steve',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 5, y: 64, z: 0 },
    visible: true,
  };

  approvedEntities = new Map<EntityId, Entity>();
  visibleOakLogs: Position[] = [];
  inventory = new Map<string, number>();
  chestItems = new Map<string, number>();
  inventoryFull = false;

  pathfinderClearedCount = 0;
  controlsClearedCount = 0;
  diggingStoppedCount = 0;
  containerClosedCount = 0;
  chestSessionClosedCount = 0;

  moveHook?: (target: Position, maxDistanceBlocks: number, signal: AbortSignal) => Promise<void>;
  followHook?: (target: Position, followDistanceBlocks: number, signal: AbortSignal) => Promise<void>;
  mineHook?: (blockPosition: Position, signal: AbortSignal) => Promise<void>;
  depositDropOnGroundInsteadOfChest = false;

  getBotState() {
    return {
      world_id: this.botWorldId,
      dimension: this.botDimension,
      position: this.botPosition,
    };
  }

  getAuthorizedPlayerState() {
    return this.playerState;
  }

  resolveApprovedEntity(entityId: EntityId): Entity | undefined {
    return this.approvedEntities.get(entityId);
  }

  async moveToPosition(target: Position, maxDistanceBlocks: number, signal: AbortSignal): Promise<void> {
    if (this.moveHook) {
      await this.moveHook(target, maxDistanceBlocks, signal);
      return;
    }
    if (signal.aborted) {
      throw new Error('Move aborted');
    }
    this.botPosition = { x: target.x - 1, y: target.y, z: target.z };
  }

  async followPlayerStep(target: Position, followDistanceBlocks: number, signal: AbortSignal): Promise<void> {
    if (this.followHook) {
      await this.followHook(target, followDistanceBlocks, signal);
      return;
    }
    if (signal.aborted) {
      throw new Error('Follow aborted');
    }
    this.botPosition = { x: target.x - 1, y: target.y, z: target.z };
  }

  findVisibleOakLogs(): readonly Position[] {
    return this.visibleOakLogs;
  }

  async mineAndCollectOakLog(blockPosition: Position, signal: AbortSignal): Promise<void> {
    if (this.mineHook) {
      await this.mineHook(blockPosition, signal);
      return;
    }
    if (signal.aborted) {
      throw new Error('Mine aborted');
    }
    this.visibleOakLogs = this.visibleOakLogs.filter(
      (p) => p.x !== blockPosition.x || p.y !== blockPosition.y || p.z !== blockPosition.z,
    );
    const current = this.inventory.get(OAK_LOG_ITEM_NAME) ?? 0;
    this.inventory.set(OAK_LOG_ITEM_NAME, current + 1);
  }

  craftedItems: string[] = [];
  isKnownItem(itemName: string): boolean {
    return itemName !== 'not_an_item';
  }
  food = 10;
  foodItems = new Map<string, number>([['bread', 2]]);
  async eatFood(itemName: string | null): Promise<{ item: string; foodBefore: number; foodAfter: number }> {
    const name = itemName ?? [...this.foodItems.keys()][0];
    if (!name || !this.foodItems.get(name)) throw new Error('No safe food in inventory.');
    if (this.food >= 20) throw new Error('Not hungry (hunger bar is full); cannot eat in survival.');
    const before = this.food;
    this.food = Math.min(20, this.food + 5);
    this.foodItems.set(name, this.foodItems.get(name)! - 1);
    return { item: name, foodBefore: before, foodAfter: this.food };
  }
  placed: string[] = [];
  async placeBlock(blockName: string): Promise<Position> {
    this.placed.push(blockName);
    return { x: 1, y: 64, z: 1 };
  }
  chestMoves = 3;
  async transferWithChest(): Promise<{ total: number; summary: string; chest: Position }> {
    return { total: this.chestMoves, summary: `${this.chestMoves} oak_log`, chest: { x: 2, y: 64, z: 2 } };
  }
  worn: string[] = ['iron_helmet', 'iron_boots'];
  async unequipSlots(): Promise<string[]> {
    const r = this.worn;
    this.worn = [];
    return r;
  }
  async equipAllArmor(): Promise<string[]> {
    return ['iron_helmet', 'iron_chestplate'];
  }
  approachDistance = 1;
  async approachTarget(target: string): Promise<{ name: string; position: Position; distance: number }> {
    if (target === 'nothing') throw new Error('No nothing within 32 blocks.');
    return { name: target, position: { x: 3, y: 64, z: 3 }, distance: this.approachDistance };
  }
  async lookAtTarget(target: string): Promise<string> {
    if (target === 'nothing') throw new Error('No nothing within 32 blocks.');
    return target === 'player' ? 'you' : target;
  }
  findDistance = 1;
  async findAndGoTo(target: string): Promise<{ name: string; position: Position; distance: number }> {
    if (target === 'dragon_lair') throw new Error('I do not know how to find "dragon_lair".');
    return { name: target, position: { x: 5, y: 50, z: 5 }, distance: this.findDistance };
  }
  isKnownBlock(blockName: string): boolean {
    return blockName !== 'not_a_block';
  }
  minedLimit = Infinity;
  async mineBlocks(_blockName: string, count: number): Promise<number> {
    return Math.min(count, this.minedLimit);
  }
  canSmelt(itemName: string): boolean {
    return itemName === 'iron_ingot';
  }
  async smeltItem(itemName: string, count: number): Promise<void> {
    this.inventory.set(itemName, (this.inventory.get(itemName) ?? 0) + count);
  }
  async craftItem(itemName: string, count: number): Promise<void> {
    this.craftedItems.push(`${itemName}:${count}`);
    this.inventory.set(itemName, (this.inventory.get(itemName) ?? 0) + count);
  }
  getInventoryItemCount(itemName: string): number {
    return this.inventory.get(itemName) ?? 0;
  }

  isKnownEntityType(entityName: string): boolean {
    return entityName !== 'not_a_mob';
  }
  killLimit = Infinity;
  attacked: string[] = [];
  async attackMobs(target: string, count: number): Promise<{ killed: number; pickedUp: number }> {
    this.attacked.push(target);
    return { killed: Math.min(count, this.killLimit), pickedUp: 1 };
  }
  sleeping = false;
  canSleep = true;
  async sleepInBed(): Promise<Position> {
    if (!this.canSleep) throw new Error('I can only sleep at night or during a thunderstorm.');
    this.sleeping = true;
    return { x: 3, y: 64, z: 3 };
  }
  async wakeUp(): Promise<void> {
    this.sleeping = false;
  }
  equipped = new Map<string, string>();
  async equipItem(itemName: string, slot: EquipSlot | null): Promise<EquipSlot> {
    const used = slot ?? 'hand';
    this.equipped.set(used, itemName);
    return used;
  }
  givenTotal = 2;
  async giveItemToPlayer(itemName: string, count: number | null): Promise<{ total: number; summary: string }> {
    const total = Math.min(count ?? this.givenTotal, this.givenTotal);
    return { total, summary: `${total} ${itemName}` };
  }
  useTarget: { block: string; position: Position; change: string | null } | null = {
    block: 'oak_door', position: { x: 1, y: 64, z: 1 }, change: 'opened',
  };
  lastUseOptions: unknown = null;
  async useTargetBlock(
    _signal?: AbortSignal,
    options?: unknown,
  ): Promise<{ block: string; position: Position; change: string | null }> {
    this.lastUseOptions = options ?? null;
    if (!this.useTarget) throw new Error('I cannot see the block you are looking at.');
    return this.useTarget;
  }
  farmLimit = Infinity;
  async farmCrops(_mode: 'harvest' | 'plant', _crop: FarmCrop, count: number): Promise<{ done: number; extra: number }> {
    const done = Math.min(count, this.farmLimit);
    return { done, extra: done };
  }
  fishLimit = Infinity;
  async fishItems(count: number): Promise<{ caught: number; summary: string }> {
    const caught = Math.min(count, this.fishLimit);
    return { caught, summary: `${caught} cod` };
  }
  buildShortfall = 0;
  async buildStructure(): Promise<{ placed: number; required: number }> {
    return { placed: 10 - this.buildShortfall, required: 10 };
  }
  pickupTotal = 3;
  async pickupNearbyItems(): Promise<{ total: number; summary: string }> {
    return { total: this.pickupTotal, summary: `${this.pickupTotal} oak_log` };
  }
  behaviors = new Map<string, boolean>();
  setBackgroundBehavior(behavior: BackgroundBehavior, enabled: boolean): boolean {
    this.behaviors.set(behavior, enabled);
    return enabled;
  }

  isInventoryFull(): boolean {
    return this.inventoryFull;
  }

  async openChestSession(_chestPosition: Position, signal: AbortSignal): Promise<ChestSession> {
    if (signal.aborted) {
      throw new Error('Open chest aborted');
    }
    return {
      getChestItemCount: (itemName: string) => this.chestItems.get(itemName) ?? 0,
      depositItems: async (itemName: string, count: number, innerSignal: AbortSignal) => {
        if (innerSignal.aborted) {
          throw new Error('Deposit aborted');
        }
        const currentInv = this.inventory.get(itemName) ?? 0;
        const transferred = Math.min(currentInv, count);
        this.inventory.set(itemName, currentInv - transferred);
        if (!this.depositDropOnGroundInsteadOfChest) {
          const currentChest = this.chestItems.get(itemName) ?? 0;
          this.chestItems.set(itemName, currentChest + transferred);
        }
        return transferred;
      },
      close: async () => {
        this.chestSessionClosedCount++;
      },
    };
  }

  clearPathfinderGoal(): void {
    this.pathfinderClearedCount++;
  }

  clearControlStates(): void {
    this.controlsClearedCount++;
  }

  stopDigging(): void {
    this.diggingStoppedCount++;
  }

  async closeActiveContainer(): Promise<void> {
    this.containerClosedCount++;
  }
}

function createContext(overrides?: Partial<SkillContext>): SkillContext {
  return {
    signal: new AbortController().signal,
    timeout_ms: 2000,
    player_authorized: true,
    player_navigation_requested: true,
    max_replans: 2,
    ...overrides,
  };
}

function makeResponse(
  action: AgentResponse['action'],
  actionArgs: Record<string, unknown> = {},
): AgentResponse {
  return {
    reply: 'Ok.',
    evidence_ids: ['evt_1'],
    action,
    action_args: actionArgs,
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'None',
    },
  };
}

test('StopSkill: clears all movement, digging and container states and keeps the position', async () => {
  const world = new FakeWorldAdapter();
  let activeCancelled = false;
  const stopSkill = new StopSkill(world, () => {
    activeCancelled = true;
  });

  const result = await stopSkill.execute(makeResponse('stop'), createContext());
  assert.equal(result.status, 'verified_success');
  assert.equal(activeCancelled, true);
  assert.equal(world.pathfinderClearedCount, 1);
  assert.equal(world.controlsClearedCount, 1);
  assert.equal(world.diggingStoppedCount, 1);
  assert.equal(world.containerClosedCount, 1);
});

test('FollowPlayerSkill: follows a visible authorized player at an allowed distance and verifies', async () => {
  const world = new FakeWorldAdapter();
  const skill = new FollowPlayerSkill(world);

  const result = await skill.execute(makeResponse('follow_player'), createContext());
  assert.equal(result.status, 'verified_success');
  assert.equal(world.botPosition.x, 4);
  assert.ok(world.pathfinderClearedCount >= 1);
});

test('FollowPlayerSkill: does not walk to an estimated coordinate when the player is not visible and fails', async () => {
  const world = new FakeWorldAdapter();
  world.playerState = {
    username: 'Steve',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 50, y: 64, z: 50 },
    visible: false,
  };
  const skill = new FollowPlayerSkill(world);

  const result = await skill.execute(makeResponse('follow_player'), createContext());
  assert.equal(result.status, 'failed');
  assert.equal(world.botPosition.x, 0);
});

test('GoToSkill: rejects without player confirmation or an explicit go request', async () => {
  const world = new FakeWorldAdapter();
  const targetId: EntityId = 'ent_camp';
  world.approvedEntities.set(targetId, {
    entity_id: targetId,
    type: 'place',
    name: 'Camp Area',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 10, y: 64, z: 0 },
    evidence_ids: ['evt_1'],
    source: 'player_statement',
    observed_at: '2026-10-20T12:00:00+03:00',
  });

  const skill = new GoToSkill(world);

  const unauthorizedResult = await skill.execute(
    makeResponse('go_to', { target_entity_id: targetId }),
    createContext({ player_authorized: false }),
  );
  assert.equal(unauthorizedResult.status, 'failed');

  const noRequestResult = await skill.execute(
    makeResponse('go_to', { target_entity_id: targetId }),
    createContext({ player_navigation_requested: false }),
  );
  assert.equal(noRequestResult.status, 'failed');
});

test('GoToSkill: does not go to an unconfirmed target or one with a null position, invents no coordinates', async () => {
  const world = new FakeWorldAdapter();
  const skill = new GoToSkill(world);

  const missingResult = await skill.execute(
    makeResponse('go_to', { target_entity_id: 'ent_unknown' }),
    createContext(),
  );
  assert.equal(missingResult.status, 'failed');

  const nullPosId: EntityId = 'ent_null_pos';
  world.approvedEntities.set(nullPosId, {
    entity_id: nullPosId,
    type: 'place',
    name: 'Unknown Cave',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: null,
    evidence_ids: ['evt_2'],
    source: 'player_statement',
    observed_at: '2026-10-20T12:00:00+03:00',
  });

  const nullPosResult = await skill.execute(
    makeResponse('go_to', { target_entity_id: nullPosId }),
    createContext(),
  );
  assert.equal(nullPosResult.status, 'failed');
});

test('GoToSkill: returns verified_success within 2 blocks of a confirmed target and replans on a transient error', async () => {
  const world = new FakeWorldAdapter();
  const targetId: EntityId = 'ent_mine';
  world.approvedEntities.set(targetId, {
    entity_id: targetId,
    type: 'place',
    name: 'Mine Entrance',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 12, y: 64, z: 0 },
    evidence_ids: ['evt_10'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00+03:00',
  });

  let attempts = 0;
  world.moveHook = async (target) => {
    attempts++;
    if (attempts === 1) {
      throw new Error('Transient path obstruction');
    }
    world.botPosition = { x: target.x - 1.5, y: target.y, z: target.z };
  };

  const skill = new GoToSkill(world);
  const result = await skill.execute(
    makeResponse('go_to', { target_entity_id: targetId }),
    createContext({ max_replans: 2 }),
  );

  assert.equal(result.status, 'verified_success');
  assert.equal(attempts, 2);
});

test('CollectOakSkill: collects visible oaks and verifies inventory increase; rejects counts above the limit', async () => {
  const world = new FakeWorldAdapter();
  world.visibleOakLogs = [
    { x: 2, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
  ];
  const skill = new CollectOakSkill(world);

  const excessiveResult = await skill.execute(
    makeResponse('collect_oak', { count: 999 }),
    createContext(),
  );
  assert.equal(excessiveResult.status, 'failed');

  const validResult = await skill.execute(
    makeResponse('collect_oak', { count: 2 }),
    createContext(),
  );
  assert.equal(validResult.status, 'verified_success');
  assert.equal(world.getInventoryItemCount(OAK_LOG_ITEM_NAME), 2);
});

test('CollectOakSkill: does not return verified_success if the block breaks but the item does not reach the inventory', async () => {
  const world = new FakeWorldAdapter();
  world.visibleOakLogs = [{ x: 2, y: 64, z: 0 }];
  world.mineHook = async () => {
    // The block broke but the inventory did not increase.
  };

  const skill = new CollectOakSkill(world);
  const result = await skill.execute(
    makeResponse('collect_oak', { count: 1 }),
    createContext({ max_replans: 1 }),
  );
  assert.equal(result.status, 'failed');
});

test('DepositSkill: verifies both inventory decrease and chest increase and closes the container', async () => {
  const world = new FakeWorldAdapter();
  const chestId: EntityId = 'ent_base_chest';
  world.approvedEntities.set(chestId, {
    entity_id: chestId,
    type: 'chest',
    name: 'Main Chest',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 4, y: 64, z: 0 },
    evidence_ids: ['evt_chest'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00+03:00',
  });
  world.inventory.set(OAK_LOG_ITEM_NAME, 4);

  const skill = new DepositSkill(world);
  const result = await skill.execute(
    makeResponse('deposit', { chest_entity_id: chestId }),
    createContext(),
  );

  assert.equal(result.status, 'verified_success');
  assert.equal(world.getInventoryItemCount(OAK_LOG_ITEM_NAME), 0);
  assert.equal(world.chestItems.get(OAK_LOG_ITEM_NAME), 4);
  assert.equal(world.chestSessionClosedCount, 1);
});

test('DepositSkill: fails if items drop to the ground and the chest contents do not increase', async () => {
  const world = new FakeWorldAdapter();
  const chestId: EntityId = 'ent_base_chest';
  world.approvedEntities.set(chestId, {
    entity_id: chestId,
    type: 'chest',
    name: 'Main Chest',
    world_id: 'world_main',
    dimension: 'minecraft:overworld',
    position: { x: 4, y: 64, z: 0 },
    evidence_ids: ['evt_chest'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00+03:00',
  });
  world.inventory.set(OAK_LOG_ITEM_NAME, 3);
  world.depositDropOnGroundInsteadOfChest = true;

  const skill = new DepositSkill(world);
  const result = await skill.execute(
    makeResponse('deposit', { chest_entity_id: chestId }),
    createContext(),
  );

  assert.equal(result.status, 'failed');
  assert.equal(world.chestSessionClosedCount, 1);
});

test('CompanionSkillExecutor: handles timeout, abort and off-schema output correctly', async () => {
  const world = new FakeWorldAdapter();
  world.followHook = async (_target, _dist, signal) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 200);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('Aborted'));
        },
        { once: true },
      );
    });
  };

  const executor = new CompanionSkillExecutor(world);

  // 1. Timeout test.
  const timeoutResult = await executor.execute(
    makeResponse('follow_player'),
    createContext({ timeout_ms: 30 }),
  );
  assert.equal(timeoutResult.status, 'timed_out');

  // 2. Abort with stop while running.
  const pendingFollow = executor.execute(
    makeResponse('follow_player'),
    createContext({ timeout_ms: 2000 }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const stopResult = await executor.execute(makeResponse('stop'), createContext());
  const cancelledFollowResult = await pendingFollow;

  assert.equal(stopResult.status, 'verified_success');
  assert.equal(cancelledFollowResult.status, 'cancelled');

  // 3. Off-schema response rejection.
  const invalidResponse = {
    reply: 'Invalid',
    evidence_ids: [],
    action: 'go_to',
    action_args: { wrong_arg: 123 },
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'None',
    },
  } as unknown as AgentResponse;

  const invalidResult = await executor.execute(invalidResponse, createContext());
  assert.equal(invalidResult.status, 'failed');
});

test('CraftSkill: verifies crafting by inventory increase', async () => {
  const world = new FakeWorldAdapter();
  const skill = new CraftSkill(world);
  const response = { reply: 'x', evidence_ids: [], action: 'craft', action_args: { item: 'wooden_axe', count: 1 },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse;
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  const result = await skill.execute(response, ctx);
  assert.equal(result.status, 'verified_success');
  assert.deepEqual(world.craftedItems, ['wooden_axe:1']);
});

test('CraftSkill: rejects unknown item, unauthorized player and excessive count', async () => {
  const world = new FakeWorldAdapter();
  const skill = new CraftSkill(world);
  const mk = (item: string, count: number) => ({ reply: 'x', evidence_ids: [], action: 'craft', action_args: { item, count },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ok: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('not_an_item', 1), ok)).status, 'failed');
  assert.equal((await skill.execute(mk('stick', 65), ok)).status, 'failed');
  assert.equal((await skill.execute(mk('stick', 1), { ...ok, player_authorized: false })).status, 'failed');
  assert.deepEqual(world.craftedItems, []);
});

test('SmeltSkill: verifies smelting, rejects unsupported items and excessive counts', async () => {
  const world = new FakeWorldAdapter();
  const skill = new SmeltSkill(world);
  const mk = (item: string, count: number) => ({ reply: 'x', evidence_ids: [], action: 'smelt', action_args: { item, count },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('iron_ingot', 3), ctx)).status, 'verified_success');
  assert.equal(world.getInventoryItemCount('iron_ingot'), 3);
  assert.equal((await skill.execute(mk('diamond', 1), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('iron_ingot', 17), ctx)).status, 'failed');
});

test('MineBlockSkill: verifies the mined block count; rejects missing/unknown/excessive', async () => {
  const world = new FakeWorldAdapter();
  const skill = new MineBlockSkill(world);
  const mk = (block: string, count: number) => ({ reply: 'x', evidence_ids: [], action: 'mine_block', action_args: { block, count },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('stone', 5), ctx)).status, 'verified_success');
  world.minedLimit = 2;
  assert.equal((await skill.execute(mk('stone', 5), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('not_a_block', 1), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('stone', 33), ctx)).status, 'failed');
});

test('EatSkill: eats food, fails when full or without food', async () => {
  const world = new FakeWorldAdapter();
  const skill = new EatSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'eat', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk({}), ctx)).status, 'verified_success');
  world.food = 20;
  assert.equal((await skill.execute(mk({}), ctx)).status, 'failed');
  world.food = 5;
  assert.equal((await skill.execute(mk({ item: 'apple' }), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({}), { ...ctx, player_authorized: false })).status, 'failed');
});

test('PlaceBlockSkill: places known blocks, rejects unknown and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new PlaceBlockSkill(world);
  const mk = (block: string) => ({ reply: 'x', evidence_ids: [], action: 'place_block', action_args: { block },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('chest'), ctx)).status, 'verified_success');
  assert.equal((await skill.execute(mk('not_an_item'), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('chest'), { ...ctx, player_authorized: false })).status, 'failed');
  assert.deepEqual(world.placed, ['chest']);
});

test('ChestTransferSkill: verifies moved items, fails when nothing moved or args invalid', async () => {
  const world = new FakeWorldAdapter();
  const skill = new ChestTransferSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'chest_transfer', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk({ direction: 'put', item: 'all' }), ctx)).status, 'verified_success');
  world.chestMoves = 0;
  assert.equal((await skill.execute(mk({ direction: 'take', item: 'bread', count: 2 }), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({ direction: 'sideways', item: 'all' }), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({ direction: 'put', item: 'not_an_item' }), ctx)).status, 'failed');
});

// Builds a schema-shaped response for the new survival skills.
function mkAction(action: string, args: Record<string, unknown>): AgentResponse {
  return { reply: 'x', evidence_ids: [], action, action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse;
}
const survivalCtx = (): SkillContext => ({ signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true });

test('AttackSkill: verifies kills, rejects protected/unknown targets, bad counts and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new AttackSkill(world);
  assert.equal((await skill.execute(mkAction('attack', { target: 'zombie', count: 2 }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('attack', { target: 'hostile' }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('attack', { target: 'villager' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('attack', { target: 'player' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('attack', { target: 'not_a_mob' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('attack', { target: 'cow', count: 17 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('attack', { target: 'cow' }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
  world.killLimit = 1;
  assert.equal((await skill.execute(mkAction('attack', { target: 'cow', count: 3 }), survivalCtx())).status, 'failed');
  assert.deepEqual(world.attacked, ['zombie', 'hostile', 'cow']);
});

test('SleepSkill: sleeps when possible, reports failure and wakes on stop', async () => {
  const world = new FakeWorldAdapter();
  const skill = new SleepSkill(world);
  assert.equal((await skill.execute(mkAction('sleep', {}), survivalCtx())).status, 'verified_success');
  assert.equal(world.sleeping, true);
  await skill.stop();
  assert.equal(world.sleeping, false);
  world.canSleep = false;
  assert.equal((await skill.execute(mkAction('sleep', {}), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('sleep', {}), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('EquipSkill: auto-detects armor slots, rejects invalid slot/item and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new EquipSkill(world);
  assert.equal(detectEquipSlot('iron_helmet'), 'head');
  assert.equal(detectEquipSlot('diamond_chestplate'), 'torso');
  assert.equal(detectEquipSlot('leather_leggings'), 'legs');
  assert.equal(detectEquipSlot('golden_boots'), 'feet');
  assert.equal(detectEquipSlot('shield'), 'off-hand');
  assert.equal(detectEquipSlot('iron_sword'), 'hand');
  assert.equal((await skill.execute(mkAction('equip', { item: 'iron_helmet' }), survivalCtx())).status, 'verified_success');
  assert.equal(world.equipped.get('head'), 'iron_helmet');
  assert.equal((await skill.execute(mkAction('equip', { item: 'torch', slot: 'off-hand' }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('equip', { item: 'torch', slot: 'pocket' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('equip', { item: 'not_an_item' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('equip', { item: 'torch' }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('GiveItemSkill: verifies tossed items, fails with nothing to give, invalid args or unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new GiveItemSkill(world);
  assert.equal((await skill.execute(mkAction('give_item', { item: 'bread', count: 1 }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('give_item', { item: 'all' }), survivalCtx())).status, 'verified_success');
  world.givenTotal = 0;
  assert.equal((await skill.execute(mkAction('give_item', { item: 'bread' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('give_item', { item: 'not_an_item' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('give_item', { item: 'bread', count: 0 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('give_item', { item: 'bread' }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('UseBlockSkill: activates the target block, fails without a target or when unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new UseBlockSkill(world);
  const ok = await skill.execute(mkAction('use_block', {}), survivalCtx());
  assert.equal(ok.status, 'verified_success');
  assert.match(ok.message, /opened/);
  world.useTarget = null;
  assert.equal((await skill.execute(mkAction('use_block', {}), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('use_block', {}), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('FarmSkill: verifies harvested/planted counts, rejects invalid args and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new FarmSkill(world);
  assert.equal((await skill.execute(mkAction('farm', { mode: 'harvest', crop: 'wheat', count: 4 }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('farm', { mode: 'plant', crop: 'carrots' }), survivalCtx())).status, 'verified_success');
  world.farmLimit = 0;
  assert.equal((await skill.execute(mkAction('farm', { mode: 'harvest', crop: 'wheat' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('farm', { mode: 'dance', crop: 'wheat' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('farm', { mode: 'harvest', crop: 'melon' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('farm', { mode: 'harvest', crop: 'wheat' }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('FishSkill: verifies catches, rejects bad counts, partial catches and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new FishSkill(world);
  assert.equal((await skill.execute(mkAction('fish', { count: 3 }), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('fish', { count: 17 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('fish', {}), survivalCtx())).status, 'failed');
  world.fishLimit = 1;
  assert.equal((await skill.execute(mkAction('fish', { count: 2 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('fish', { count: 1 }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('BuildSkill: verifies the placed count, rejects invalid shape/size/block and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new BuildSkill(world);
  assert.equal((await skill.execute(mkAction('build', { shape: 'wall', block: 'cobblestone', width: 5, height: 2 }), survivalCtx())).status, 'verified_success');
  world.buildShortfall = 3;
  assert.equal((await skill.execute(mkAction('build', { shape: 'shelter', block: 'oak_planks' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('build', { shape: 'castle', block: 'stone' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('build', { shape: 'wall', block: 'stone', width: 9 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('build', { shape: 'wall', block: 'not_an_item' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('build', { shape: 'floor', block: 'stone' }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('PickupItemsSkill: verifies inventory gain, fails when nothing picked up, bad radius or unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new PickupItemsSkill(world);
  assert.equal((await skill.execute(mkAction('pickup_items', {}), survivalCtx())).status, 'verified_success');
  assert.equal((await skill.execute(mkAction('pickup_items', { radius: 17 }), survivalCtx())).status, 'failed');
  world.pickupTotal = 0;
  assert.equal((await skill.execute(mkAction('pickup_items', { radius: 4 }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('pickup_items', {}), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('SetBehaviorSkill: toggles behaviors, rejects invalid args and unauthorized', async () => {
  const world = new FakeWorldAdapter();
  const skill = new SetBehaviorSkill(world);
  assert.equal((await skill.execute(mkAction('set_behavior', { behavior: 'self_defense', enabled: false }), survivalCtx())).status, 'verified_success');
  assert.equal(world.behaviors.get('self_defense'), false);
  assert.equal((await skill.execute(mkAction('set_behavior', { behavior: 'flying', enabled: true }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('set_behavior', { behavior: 'auto_eat', enabled: 'yes' }), survivalCtx())).status, 'failed');
  assert.equal((await skill.execute(mkAction('set_behavior', { behavior: 'auto_eat', enabled: true }), { ...survivalCtx(), player_authorized: false })).status, 'failed');
});

test('Executor + schema: new survival actions pass the response schema and route to their skills', async () => {
  const world = new FakeWorldAdapter();
  const executor = new CompanionSkillExecutor(world);
  const samples: Array<[string, Record<string, unknown>]> = [
    ['attack', { target: 'cow', count: 1 }],
    ['sleep', {}],
    ['equip', { item: 'iron_helmet', slot: 'head' }],
    ['give_item', { item: 'bread', count: 1 }],
    ['use_block', {}],
    ['farm', { mode: 'harvest', crop: 'wheat', count: 2 }],
    ['fish', { count: 1 }],
    ['build', { shape: 'pillar', block: 'dirt', height: 3 }],
    ['pickup_items', { radius: 8 }],
    ['set_behavior', { behavior: 'auto_eat', enabled: true }],
  ];
  for (const [action, args] of samples) {
    const result = await executor.execute(mkAction(action, args), survivalCtx());
    assert.equal(result.status, 'verified_success', `${action}: ${result.message}`);
  }
  assert.equal((await executor.execute(mkAction('build', { shape: 'pillar', block: 'dirt', extra: 1 }), survivalCtx())).status, 'failed');
});

test('EquipSkill: item "armor" wears every armor piece at once', async () => {
  const world = new FakeWorldAdapter();
  const skill = new EquipSkill(world);
  const response = { reply: 'x', evidence_ids: [], action: 'equip', action_args: { item: 'armor' },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse;
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  const result = await skill.execute(response, ctx);
  assert.equal(result.status, 'verified_success');
  assert.match(result.message, /iron_helmet, iron_chestplate/);
});

test('UnequipSkill: takes armor off, fails when nothing is worn or slot invalid', async () => {
  const world = new FakeWorldAdapter();
  const skill = new UnequipSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'unequip', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  const ok = await skill.execute(mk({}), ctx);
  assert.equal(ok.status, 'verified_success');
  assert.match(ok.message, /iron_helmet, iron_boots/);
  assert.equal((await skill.execute(mk({}), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({ slot: 'tail' }), ctx)).status, 'failed');
});

test('UseBlockSkill: named block options are passed through; invalid state rejected', async () => {
  const world = new FakeWorldAdapter();
  const skill = new UseBlockSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'use_block', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk({ block: 'door', state: 'close', all: true }), ctx)).status, 'verified_success');
  assert.deepEqual(world.lastUseOptions, { block: 'door', state: 'close', all: true });
  assert.equal((await skill.execute(mk({ block: 'door', state: 'smash' }), ctx)).status, 'failed');
});

test('ApproachSkill: succeeds when close, fails when far, missing or invalid', async () => {
  const world = new FakeWorldAdapter();
  const skill = new ApproachSkill(world);
  const mk = (target: string) => ({ reply: 'x', evidence_ids: [], action: 'approach', action_args: { target },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('chest'), ctx)).status, 'verified_success');
  world.approachDistance = 9;
  assert.equal((await skill.execute(mk('chest'), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('nothing'), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('Bad Target'), ctx)).status, 'failed');
});

test('LookAtSkill: defaults to the player, fails on missing target', async () => {
  const world = new FakeWorldAdapter();
  const skill = new LookAtSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'look_at', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  const ok = await skill.execute(mk({}), ctx);
  assert.equal(ok.status, 'verified_success');
  assert.equal(ok.message, 'Looking at you.');
  assert.equal((await skill.execute(mk({ target: 'nothing' }), ctx)).status, 'failed');
});

test('LookAtSkill: keep=true reports continuous tracking', async () => {
  const world = new FakeWorldAdapter();
  const skill = new LookAtSkill(world);
  const r = await skill.execute({ reply: 'x', evidence_ids: [], action: 'look_at', action_args: { target: 'player', keep: true },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse,
    { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true });
  assert.equal(r.status, 'verified_success');
  assert.equal(r.message, 'Keeping my eyes on you.');
});

test('FindSkill: reports found target, fails when unreachable, unknown or radius invalid', async () => {
  const world = new FakeWorldAdapter();
  const skill = new FindSkill(world);
  const mk = (args: Record<string, unknown>) => ({ reply: 'x', evidence_ids: [], action: 'find', action_args: args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx: SkillContext = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  const ok = await skill.execute(mk({ target: 'cave' }), ctx);
  assert.equal(ok.status, 'verified_success');
  assert.match(ok.message, /Found cave at \(5, 50, 5\)/);
  world.findDistance = 20;
  assert.equal((await skill.execute(mk({ target: 'cave' }), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({ target: 'dragon_lair' }), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk({ target: 'cave', radius: 5000 }), ctx)).status, 'failed');
});

test('selectNearestVisibleChest: resolves nearest LoS-visible chest and rejects occluded or out-of-range chests', () => {
  const recorded: Position = { x: 1, y: 78, z: -4 };

  // 1. Exact matching visible chest at the recorded coordinate wins
  assert.deepEqual(
    selectNearestVisibleChest(recorded, [
      { position: { x: 3, y: 78, z: -4 }, visible: true },
      { position: { x: 1, y: 78, z: -4 }, visible: true },
    ]),
    { x: 1, y: 78, z: -4 },
  );

  // 2. Recorded coordinate is player standing air block -> resolves nearest visible chest nearby
  assert.deepEqual(
    selectNearestVisibleChest(recorded, [
      { position: { x: 6, y: 78, z: -4 }, visible: true },
      { position: { x: 3, y: 78, z: -4 }, visible: true },
    ]),
    { x: 3, y: 78, z: -4 },
  );

  // 3. Occluded (behind-wall) chest is strictly ignored even if closer than a visible chest
  assert.deepEqual(
    selectNearestVisibleChest(recorded, [
      { position: { x: 2, y: 78, z: -4 }, visible: false },
      { position: { x: 4, y: 78, z: -4 }, visible: true },
    ]),
    { x: 4, y: 78, z: -4 },
  );

  // 4. Out-of-range visible chests return null
  assert.equal(
    selectNearestVisibleChest(
      recorded,
      [{ position: { x: 12, y: 78, z: -4 }, visible: true }],
      6,
    ),
    null,
  );
});
