/**
 * skills.test.ts - Izinli bes temel beceri ve yurutucu birim testleri.
 *
 * Bu dosya src/skills/ altindaki modulleri test eder:
 *   - StopSkill: Pathfinder, kontrol tuslari, kazma ve konteynerlerin sifirlanmasi.
 *   - FollowPlayerSkill: Gorunur oyuncuyu takip etme, gorusten cikinca durma.
 *   - GoToSkill: Onay ve istek denetimi, koordinat uydurmama, varis mesafesi dogrulamasi.
 *   - CollectOakSkill: Gorunur agac bloklarini kirma, envanter artisini dogrulama, asiri sayilari reddetme.
 *   - DepositSkill: Onayli sandiga aktarma, cift tarafli envanter/sandik degisimi dogrulamasi.
 *   - CompanionSkillExecutor: Zaman asimi, iptal sinyali ve sema disi yanit yonetimi.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entity, EntityId, Position } from '../../src/domain/types.js';
import type { AgentResponse } from '../../src/llm/response-schema.js';
import { CollectOakSkill, OAK_LOG_ITEM_NAME } from '../../src/skills/collect-oak.js';
import type {
  ChestSession,
  SkillContext,
  SkillWorldAdapter,
} from '../../src/skills/contracts.js';
import { DepositSkill } from '../../src/skills/deposit.js';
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

  getInventoryItemCount(itemName: string): number {
    return this.inventory.get(itemName) ?? 0;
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
    reply: 'Tamam.',
    evidence_ids: ['evt_1'],
    action,
    action_args: actionArgs,
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'Yok',
    },
  };
}

test('StopSkill: tüm hareket, kazma ve konteyner durumlarını temizler ve konumu korur', async () => {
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

test('FollowPlayerSkill: görünür yetkili oyuncuyu izinli mesafede takip eder ve doğrular', async () => {
  const world = new FakeWorldAdapter();
  const skill = new FollowPlayerSkill(world);

  const result = await skill.execute(makeResponse('follow_player'), createContext());
  assert.equal(result.status, 'verified_success');
  assert.equal(world.botPosition.x, 4);
  assert.ok(world.pathfinderClearedCount >= 1);
});

test('FollowPlayerSkill: oyuncu görünür değilken tahmini koordinata yürümez ve hata döner', async () => {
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

test('GoToSkill: oyuncu onayı veya açık gitme isteği yoksa reddeder', async () => {
  const world = new FakeWorldAdapter();
  const targetId: EntityId = 'ent_camp';
  world.approvedEntities.set(targetId, {
    entity_id: targetId,
    type: 'place',
    name: 'Kamp Alanı',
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

test('GoToSkill: onaylı olmayan veya konumu null olan hedefe gitmez, koordinat uydurmaz', async () => {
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
    name: 'Bilinmeyen Mağara',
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

test('GoToSkill: onaylı hedefe 2 blok yaklaşınca verified_success döner ve geçici hatada yeniden planlar', async () => {
  const world = new FakeWorldAdapter();
  const targetId: EntityId = 'ent_mine';
  world.approvedEntities.set(targetId, {
    entity_id: targetId,
    type: 'place',
    name: 'Maden Girişi',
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
      throw new Error('Geçici yol engeli');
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

test('CollectOakSkill: görünür meşeleri toplar ve envanter artışını doğrular; üst sınırı aşan sayıyı reddeder', async () => {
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

test('CollectOakSkill: blok kırılıp eşya envantere gelmezse verified_success dönmez', async () => {
  const world = new FakeWorldAdapter();
  world.visibleOakLogs = [{ x: 2, y: 64, z: 0 }];
  world.mineHook = async () => {
    // Blok kirildi ama envanter artmadi.
  };

  const skill = new CollectOakSkill(world);
  const result = await skill.execute(
    makeResponse('collect_oak', { count: 1 }),
    createContext({ max_replans: 1 }),
  );
  assert.equal(result.status, 'failed');
});

test('DepositSkill: hem envanter azalışını hem sandık artışını doğrular ve konteyneri kapatır', async () => {
  const world = new FakeWorldAdapter();
  const chestId: EntityId = 'ent_base_chest';
  world.approvedEntities.set(chestId, {
    entity_id: chestId,
    type: 'chest',
    name: 'Ana Sandık',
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

test('DepositSkill: eşya yere düşüp sandık içeriği artmazsa başarısız döner', async () => {
  const world = new FakeWorldAdapter();
  const chestId: EntityId = 'ent_base_chest';
  world.approvedEntities.set(chestId, {
    entity_id: chestId,
    type: 'chest',
    name: 'Ana Sandık',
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

test('CompanionSkillExecutor: zaman aşımı, iptal ve şema dışı çıktıyı doğru yönetir', async () => {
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

  // 1. Sure asimi testi.
  const timeoutResult = await executor.execute(
    makeResponse('follow_player'),
    createContext({ timeout_ms: 30 }),
  );
  assert.equal(timeoutResult.status, 'timed_out');

  // 2. Calisirken stop ile iptal testi.
  const pendingFollow = executor.execute(
    makeResponse('follow_player'),
    createContext({ timeout_ms: 2000 }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const stopResult = await executor.execute(makeResponse('stop'), createContext());
  const cancelledFollowResult = await pendingFollow;

  assert.equal(stopResult.status, 'verified_success');
  assert.equal(cancelledFollowResult.status, 'cancelled');

  // 3. Sema disi yanit reddi.
  const invalidResponse = {
    reply: 'Hatalı',
    evidence_ids: [],
    action: 'go_to',
    action_args: { wrong_arg: 123 },
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'Yok',
    },
  } as unknown as AgentResponse;

  const invalidResult = await executor.execute(invalidResponse, createContext());
  assert.equal(invalidResult.status, 'failed');
});
