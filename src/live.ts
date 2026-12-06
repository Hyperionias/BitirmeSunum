/**
 * live.ts - Live Minecraft Companion Runner (English LLM + M2 Graph Memory + 5 Verified Skills).
 *
 * Connects the Mineflayer bot to CompanionOrchestrator, CompanionSkillExecutor,
 * WorldObserver, and MemoryStoreManager:
 * - Allowed 5 skills: follow_player, go_to, collect_oak, deposit, stop
 * - Memory modes: M0 (recent 6 messages), M1 (vector), M2 (2-hop verified Graph Memory)
 * - Explicit X Y Z coordinate parsing, continuous player following, and multi-wood log collection.
 */

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import pkgPathfinder from 'mineflayer-pathfinder';
import armorManager from 'mineflayer-armor-manager';
import { Vec3 } from 'vec3';
import { CompanionOrchestrator, type OrchestratorModelAdapter } from './agent/orchestrator.js';
import { hasPlayerNavigationIntent } from './agent/guards.js';
import { createBotConnection } from './bot/connection.js';
import { loadConfiguration, projectRoot } from './config/load.js';
import type { AppConfig } from './config/schema.js';
import { isAuthorizedPlayer } from './bot/owner.js';
import { parseExplicitCoordinates, type ExtractionContext } from './conversation/candidate-extractor.js';
import { detectMemoryCandidateWithLlm } from './conversation/llm-candidate-detector.js';
import type { Entity, EntityId, EventId, Position } from './domain/types.js';
import { createGoogleAiClient } from './llm/google-client.js';
import { buildSkillArgumentGuide } from './llm/prompts.js';
import { dashboard } from './dashboard/server.js';
import { PolicyInference } from './learning/inference.js';
import {
  DEFAULT_MEMORY_BUDGET_TOKENS,
  estimateTokens,
  GraphStore,
  retrieveM1Entities,
  retrieveM2Graph,
} from './memory/index.js';
import { PolicyStorageManager } from './storage/read-only-policy.js';

function getCliArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1]?.trim();
  }
  const prefixed = process.argv.find((a) => a.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1).trim() : undefined;
}

const RAW_BOT_MODE = (getCliArgValue('--mode') ?? process.env['BOT_MODE'] ?? 'companion').toLowerCase();
const BOT_MODE: 'experiment' | 'companion' = RAW_BOT_MODE === 'experiment' ? 'experiment' : 'companion';
const REQUESTED_POLICY_MODE: 'F0' | 'F1' =
  (getCliArgValue('--policy') ?? process.env['POLICY_MODE'] ?? 'F1').toUpperCase() === 'F0' ? 'F0' : 'F1';
const EXPERIMENT_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'none',
  'follow_player',
  'go_to',
  'collect_oak',
  'deposit',
  'stop',
]);

// The --dashboard flag or DASHBOARD_PORT opens the live monitoring dashboard.
const DASHBOARD_ENABLED = process.argv.includes('--dashboard') || Boolean(process.env['DASHBOARD_PORT']?.trim());
import { agentResponseSchema, type AgentResponse } from './llm/response-schema.js';
import { MemoryStoreManager } from './memory/updates.js';
import type { BlockObservationCandidate } from './observation/observer.js';
import {
  euclideanDistance3D,
  type BackgroundBehavior,
  type BuildShape,
  type ChestSession,
  type EquipSlot,
  type FarmCrop,
  type SkillWorldAdapter,
} from './skills/contracts.js';
import { PROTECTED_MOB_TYPES } from './skills/attack.js';
import {
  NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS,
  selectNearestVisibleChest,
  type VisibleChestCandidate,
} from './skills/deposit.js';
import { CompanionSkillExecutor } from './skills/executor.js';
import { ForgetMemorySkill } from './skills/forget-memory.js';
import { SURROUNDING_CATEGORIES, categoryOf, summarizeSurroundings, type ScannedBlock } from './observation/surroundings.js';
import { resolveCraftRequest } from './skills/craft-intent.js';
import { isLookedAtMineRequest, resolveMineRequest } from './skills/look-intent.js';
import { FUEL_ITEMS, SMELT_RECIPES, WOOD_FUEL_PER_ITEM, resolveSmeltRequest } from './skills/smelt-data.js';
import { FollowPlayerSkill } from './skills/follow-player.js';
import { GoToSkill } from './skills/go-to.js';

const { pathfinder, Movements, goals } = pkgPathfinder;

loadEnv({ path: join(projectRoot, '.env'), quiet: true });

// All tree log block/item names treated as collectable wood logs in live mode
const LOG_BLOCK_NAMES = new Set([
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'cherry_log',
  'mangrove_log',
]);

function isLogBlockOrItem(name: string | undefined): boolean {
  if (!name) return false;
  return LOG_BLOCK_NAMES.has(name) || name.endsWith('_log');
}

function stripThinkingAndFences(rawText: string): string {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const codeBlockMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    return codeBlockMatch[1].trim();
  }
  return withoutThink;
}

function sendInGameChat(bot: any, message: string): void {
  if (!message) return;
  const singleLine = message.replace(/[\r\n]+/g, ' ').trim();
  const maxLen = 200;
  if (singleLine.length <= maxLen) {
    bot.chat(singleLine);
  } else {
    const part1 = singleLine.slice(0, maxLen);
    const part2 = singleLine.slice(maxLen, maxLen * 2);
    bot.chat(part1);
    setTimeout(() => {
      if (part2) bot.chat(part2);
    }, 700);
  }
}

// Mob types treated as hostile for "hostile" attack targets and self-defense.
// Neutral or very dangerous mobs (enderman, piglin, zombified_piglin, warden) are only attacked when named.
const HOSTILE_MOB_NAMES: ReadonlySet<string> = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'wither_skeleton', 'creeper', 'spider',
  'cave_spider', 'witch', 'slime', 'magma_cube', 'phantom', 'pillager', 'vindicator', 'evoker', 'ravager', 'vex',
  'blaze', 'ghast', 'silverfish', 'endermite', 'guardian', 'elder_guardian', 'hoglin', 'zoglin', 'piglin_brute',
  'shulker',
]);
const NEVER_AUTO_TARGET: ReadonlySet<string> = new Set(['enderman', 'piglin', 'zombified_piglin', 'warden']);

function isHostileMob(entity: any): boolean {
  if (!entity || entity.type === 'player') return false;
  const name = String(entity.name ?? '');
  if (PROTECTED_MOB_TYPES.has(name) || NEVER_AUTO_TARGET.has(name)) return false;
  return HOSTILE_MOB_NAMES.has(name) || entity.type === 'hostile';
}

class LiveMineflayerWorldAdapter implements SkillWorldAdapter {
  private activeContainer: any = null;
  private entityResolver: (id: EntityId) => Entity | undefined = () => undefined;
  private continuousFollowActive = false;
  private targetCollectionAnchor: Position | null = null;
  private placeTarget: { ref: Position; face: Position } | null = null;

  public setPlaceTarget(target: { ref: Position; face: Position } | null): void {
    this.placeTarget = target;
  }

  constructor(
    private readonly bot: any,
    private readonly authorizedPlayer: string,
    private readonly maxDistanceBlocks: number,
  ) {}

  public setEntityResolver(resolver: (id: EntityId) => Entity | undefined): void {
    this.entityResolver = resolver;
  }

  public setTargetCollectionAnchor(anchor: Position | null): void {
    this.targetCollectionAnchor = anchor;
  }

  public enableContinuousFollow(): void {
    this.continuousFollowActive = true;
    const playerEntity = this.bot.players?.[this.authorizedPlayer]?.entity;
    if (playerEntity) {
      this.bot.pathfinder.setGoal(new goals.GoalFollow(playerEntity, 2), true);
    }
  }

  public disableContinuousFollow(): void {
    this.continuousFollowActive = false;
  }

  public isFollowingContinuously(): boolean {
    return this.continuousFollowActive;
  }

  public getBotState(): {
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
  } {
    const pos = this.bot.entity?.position ?? { x: 0, y: 64, z: 0 };
    return {
      world_id: 'world_main',
      dimension: String(this.bot.game?.dimension ?? 'overworld').replace(/^minecraft:/, ''),
      position: {
        x: Math.round(pos.x),
        y: Math.round(pos.y),
        z: Math.round(pos.z),
      },
    };
  }

  public getAuthorizedPlayerState(): {
    readonly username: string;
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
    readonly visible: boolean;
  } | null {
    const playerObj = this.bot.players?.[this.authorizedPlayer];
    const entity = playerObj?.entity;
    if (!entity || !entity.position) {
      return null;
    }

    const botState = this.getBotState();
    const playerPos: Position = {
      x: Math.round(entity.position.x),
      y: Math.round(entity.position.y),
      z: Math.round(entity.position.z),
    };
    const dist = euclideanDistance3D(botState.position, playerPos);

    return {
      username: this.authorizedPlayer,
      world_id: botState.world_id,
      dimension: botState.dimension,
      position: playerPos,
      // Allow seeing/following the player anywhere within loaded entity range (up to 128 blocks)
      visible: dist <= 128,
    };
  }

  public resolveApprovedEntity(entityId: EntityId): Entity | undefined {
    return this.entityResolver(entityId);
  }

  public async moveToPosition(
    target: Position,
    maxDistanceBlocks: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error('Movement cancelled.');
    }

    this.continuousFollowActive = false;
    const currentPos = this.getBotState().position;
    if (euclideanDistance3D(currentPos, target) <= maxDistanceBlocks) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        this.bot.removeListener('goal_reached', onGoalReached);
        this.bot.removeListener('path_update', onPathUpdate);
        clearInterval(checkInterval);
      };

      const onAbort = () => {
        cleanup();
        if (!this.continuousFollowActive) {
          try {
            this.bot.pathfinder?.setGoal(null);
          } catch {
            // Ignore
          }
        }
        reject(new Error('Movement cancelled.'));
      };

      const onGoalReached = () => {
        cleanup();
        resolve();
      };

      const onPathUpdate = (results: any) => {
        if (results?.status === 'noPath') {
          cleanup();
          try {
            this.bot.pathfinder?.setGoal(null);
          } catch {
            // Ignore
          }
          reject(
            new Error(`No walkable path found to (${target.x}, ${target.y}, ${target.z}).`),
          );
        }
      };

      const checkInterval = setInterval(() => {
        const nowPos = this.getBotState().position;
        if (euclideanDistance3D(nowPos, target) <= maxDistanceBlocks) {
          cleanup();
          resolve();
        }
      }, 200);

      signal.addEventListener('abort', onAbort, { once: true });
      this.bot.on('goal_reached', onGoalReached);
      this.bot.on('path_update', onPathUpdate);

      this.bot.pathfinder.setGoal(
        new goals.GoalNear(target.x, target.y, target.z, Math.max(1, Math.min(maxDistanceBlocks, 2))),
        false,
      );
    });
  }

  public async followPlayerStep(
    _target: Position,
    followDistanceBlocks: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error('Follow cancelled.');
    }

    const playerEntity = this.bot.players?.[this.authorizedPlayer]?.entity;
    if (!playerEntity) {
      throw new Error(`Player ${this.authorizedPlayer} is not in visible entity range.`);
    }

    this.continuousFollowActive = true;
    const effectiveRange = Math.min(followDistanceBlocks, 2);
    this.bot.pathfinder.setGoal(new goals.GoalFollow(playerEntity, effectiveRange), true);

    // Wait briefly so the bot starts walking toward the player, while keeping GoalFollow active
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, 600);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  public findVisibleOakLogs(): readonly Position[] {
    if (!this.bot.entity) return [];
    const searchRadius = BOT_MODE === 'experiment' ? this.maxDistanceBlocks : Math.max(this.maxDistanceBlocks, 32);
    const positions: Vec3[] = this.bot.findBlocks({
      matching: (block: any) => block && isLogBlockOrItem(block.name),
      maxDistance: searchRadius,
      count: 48,
    });

    const anchor = this.targetCollectionAnchor ?? this.getBotState().position;
    const logs: Position[] = [];
    for (const vec of positions) {
      const block = this.bot.blockAt(vec);
      if (!block || !this.hasLineOfSightToBlock(block)) continue;
      logs.push({ x: vec.x, y: vec.y, z: vec.z });
    }

    // Group by tree column (x, z): pick the closest tree horizontally first, and sort its logs bottom-to-top (lowest y first)
    logs.sort((a, b) => {
      const distA = Math.hypot(a.x - anchor.x, a.z - anchor.z);
      const distB = Math.hypot(b.x - anchor.x, b.z - anchor.z);
      if (Math.abs(distA - distB) > 0.5) {
        return distA - distB;
      }
      return a.y - b.y;
    });
    return logs;
  }

  public findVisibleObservationCandidates(): readonly BlockObservationCandidate[] {
    if (!this.bot.entity) return [];
    const positions: Vec3[] = this.bot.findBlocks({
      matching: (block: any) =>
        block &&
        (isLogBlockOrItem(block.name) ||
          block.name === 'chest' ||
          block.name === 'crafting_table'),
      maxDistance: this.maxDistanceBlocks,
      // Scan widely so enough candidates remain after the line-of-sight filter.
      count: 48,
    });

    const candidates: BlockObservationCandidate[] = [];
    for (const vec of positions) {
      if (candidates.length >= 12) break;
      const block = this.bot.blockAt(vec);
      if (!block) continue;
      // findBlocks ignores obstacles; blocks behind walls/floors are filtered out.
      if (!this.hasLineOfSightToBlock(block)) continue;
      candidates.push({
        block_type: isLogBlockOrItem(block.name) ? 'oak_log' : block.name,
        position: { x: vec.x, y: vec.y, z: vec.z },
        has_line_of_sight: true,
      });
    }
    return candidates;
  }

  // Raycasts from eye level to the block center; false if another solid block is in between.
  // On error or missing API, fail closed (treated as not seen).
  private hasLineOfSightToBlock(block: any): boolean {
    try {
      if (typeof this.bot.canSeeBlock === 'function') {
        return Boolean(this.bot.canSeeBlock(block));
      }
      if (!this.bot.world?.raycast || !this.bot.entity) return false;
      const eye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight ?? 1.62, 0);
      const target = block.position.offset(0.5, 0.5, 0.5);
      const dir = target.minus(eye);
      const range = dir.norm();
      const hit = this.bot.world.raycast(eye, dir.normalize(), range + 1);
      return Boolean(hit && hit.position.equals(block.position));
    } catch {
      return false;
    }
  }

  // Helper: Pillar up 1 block by jumping and placing a block under the bot's feet
  private async pillarUpOneBlock(
    placedPillarPositions: Position[],
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return false;

    const placeableNames = [
      'dirt',
      'cobblestone',
      'stone',
      'oak_planks',
      'birch_planks',
      'oak_log',
      'birch_log',
      'spruce_log',
    ];
    let items: any[] = this.bot.inventory?.items() ?? [];
    let blockItem = items.find(
      (i) => placeableNames.includes(i.name) || isLogBlockOrItem(i.name),
    );

    // In Creative mode, grant dirt blocks automatically if inventory is empty
    if (!blockItem && this.bot.game?.gameMode === 'creative') {
      try {
        const ItemLoader = (await import('prismarine-item')).default as any;
        const Item = ItemLoader(this.bot.version);
        const dirtId =
          (this.bot as any).registry?.itemsByName?.['dirt']?.id ??
          (this.bot as any).registry?.itemsByName?.['cobblestone']?.id;
        if (dirtId && (this.bot as any).creative?.setInventorySlot) {
          await (this.bot as any).creative.setInventorySlot(36, new Item(dirtId, 64));
          await new Promise((r) => setTimeout(r, 150));
          items = this.bot.inventory?.items() ?? [];
          blockItem = items.find(
            (i: any) => placeableNames.includes(i.name) || isLogBlockOrItem(i.name),
          );
        }
      } catch (err) {
        console.warn('[CreativeItem] Could not set creative slot:', err);
      }
    }

    if (!blockItem) {
      return false;
    }

    try {
      await this.bot.equip(blockItem, 'hand');
    } catch {
      return false;
    }

    const bx = Math.floor(this.bot.entity.position.x);
    const by = Math.floor(this.bot.entity.position.y);
    const bz = Math.floor(this.bot.entity.position.z);
    const belowVec = new Vec3(bx, by - 1, bz);
    const referenceBlock = this.bot.blockAt(belowVec);
    if (!referenceBlock || referenceBlock.name === 'air') {
      return false;
    }

    console.log(
      `   [PillarUp] Placing ${blockItem.name} at (${bx}, ${by}, ${bz}) to reach high tree logs...`,
    );

    try {
      await this.bot.lookAt(new Vec3(bx + 0.5, by, bz + 0.5), true);
      this.bot.setControlState('jump', true);

      const jumpStart = Date.now();
      let placed = false;
      while (Date.now() - jumpStart < 900) {
        if (signal.aborted) break;
        if (this.bot.entity.position.y >= by + 1.05) {
          try {
            await this.bot.placeBlock(referenceBlock, new Vec3(0, 1, 0));
            placedPillarPositions.push({ x: bx, y: by, z: bz });
            placed = true;
            break;
          } catch {
            // Retry on next tick while airborne
          }
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      this.bot.setControlState('jump', false);
      await new Promise((r) => setTimeout(r, 250));
      return placed;
    } finally {
      this.bot.setControlState('jump', false);
    }
  }

  public async mineAndCollectOakLog(blockPosition: Position, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new Error('Mining cancelled.');
    this.continuousFollowActive = false;

    // Walk horizontally to the base of the tree column (using ground level so Pathfinder doesn't try to fly to upper logs)
    const botPos = this.getBotState().position;
    const horizDist = Math.hypot(botPos.x - blockPosition.x, botPos.z - blockPosition.z);
    if (horizDist > 2.5) {
      const groundTarget: Position = {
        x: blockPosition.x,
        y: botPos.y,
        z: blockPosition.z,
      };
      await this.moveToPosition(groundTarget, 2, signal);
    }

    // Collect all logs in this tree cluster (including tall birch/oak and branches within dx:-2..2, dz:-2..2, dy:-2..22)
    const columnLogs: Vec3[] = [];
    const seenVecs = new Set<string>();

    for (let dy = -2; dy <= 22; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const candidateVec = new Vec3(blockPosition.x + dx, blockPosition.y + dy, blockPosition.z + dz);
          const key = `${candidateVec.x},${candidateVec.y},${candidateVec.z}`;
          if (seenVecs.has(key)) continue;
          seenVecs.add(key);

          const candidateBlock = this.bot.blockAt(candidateVec);
          if (candidateBlock && isLogBlockOrItem(candidateBlock.name)) {
            columnLogs.push(candidateVec);
          }
        }
      }
    }

    if (columnLogs.length === 0) {
      throw new Error(
        `No wood log block found at (${blockPosition.x}, ${blockPosition.y}, ${blockPosition.z}).`,
      );
    }

    columnLogs.sort((a, b) => a.y - b.y);
    this.bot.pathfinder.setGoal(null);

    const placedPillarPositions: Position[] = [];

    try {
      for (const targetVec of columnLogs) {
        if (signal.aborted) break;
        const currentBlock = this.bot.blockAt(targetVec);
        if (!currentBlock || !isLogBlockOrItem(currentBlock.name)) continue;

        // Ensure the bot is close enough horizontally to the tree trunk
        const curBotPos = this.bot.entity.position;
        const curHoriz = Math.hypot(
          curBotPos.x - (targetVec.x + 0.5),
          curBotPos.z - (targetVec.z + 0.5),
        );
        if (curHoriz > 2.2) {
          await this.bot.lookAt(
            new Vec3(targetVec.x + 0.5, curBotPos.y + 1.2, targetVec.z + 0.5),
            true,
          );
          this.bot.setControlState('forward', true);
          await new Promise((r) => setTimeout(r, 350));
          this.bot.clearControlStates();
        }

        // If the log is higher than the bot's reach (4.5 blocks above eye level), automatically pillar up!
        let pillarAttempts = 0;
        while (
          !signal.aborted &&
          targetVec.y + 0.5 - (this.bot.entity.position.y + 1.62) > 4.2 &&
          pillarAttempts < 4
        ) {
          pillarAttempts++;
          const pillared = await this.pillarUpOneBlock(placedPillarPositions, signal);
          if (!pillared) break;
        }

        // Equip axe if available in inventory before digging
        const axe = this.bot.inventory?.items()?.find((i: any) => i.name.includes('_axe'));
        if (axe) {
          try {
            await this.bot.equip(axe, 'hand');
          } catch {
            // Continue with hand if equip fails
          }
        }

        const beforeCount = this.getInventoryItemCount('oak_log');
        console.log(
          `   [MineDebug] GameMode=${this.bot.game?.gameMode} | Digging ${currentBlock.name} at (${targetVec.x}, ${targetVec.y}, ${targetVec.z}) | InvBefore=${beforeCount}`,
        );

        await this.bot.lookAt(new Vec3(targetVec.x + 0.5, targetVec.y + 0.5, targetVec.z + 0.5), true);
        await this.bot.dig(currentBlock);
        const brokenBlockName: string = currentBlock.name;
        const afterBlock = this.bot.blockAt(targetVec);

        if (
          this.bot.game?.gameMode === 'creative' &&
          (!afterBlock || afterBlock.name === 'air' || afterBlock.name === 'cave_air')
        ) {
          // Creative mode drops no items; instead of a virtual counter, a real item is
          // injected into the inventory so the deposit skill's transfer verification stays consistent.
          const injected = await this.injectCreativeItem(brokenBlockName);
          console.log(
            `   [MineDebug] Creative mode block break verified -> air. Injected=${injected} Count=${this.getInventoryItemCount('oak_log')}`,
          );
          continue;
        }

        // In Survival mode, walk over the dropped log item under the trunk
        try {
          const startWait = Date.now();
          while (Date.now() - startWait < 2200) {
            if (signal.aborted) break;
            if (this.getInventoryItemCount('oak_log') > beforeCount) {
              break;
            }

            const droppedItem = Object.values(this.bot.entities ?? {}).find((ent: any) => {
              if (!ent || !ent.position) return false;
              const isItem = ent.name === 'item' || ent.displayName === 'Item';
              if (!isItem) return false;
              const dx = ent.position.x - (targetVec.x + 0.5);
              const dz = ent.position.z - (targetVec.z + 0.5);
              return Math.hypot(dx, dz) <= 4.5;
            }) as any;

            const lookTarget = droppedItem?.position
              ? new Vec3(droppedItem.position.x, this.bot.entity.position.y + 1.2, droppedItem.position.z)
              : new Vec3(targetVec.x + 0.5, this.bot.entity.position.y + 1.2, targetVec.z + 0.5);

            await this.bot.lookAt(lookTarget, true);
            this.bot.setControlState('forward', true);
            await new Promise((r) => setTimeout(r, 160));
          }
        } finally {
          this.bot.clearControlStates();
        }
      }
    } finally {
      // Clean up any pillar blocks placed under the bot on the way back down
      if (placedPillarPositions.length > 0) {
        placedPillarPositions.sort((a, b) => b.y - a.y);
        for (const pPos of placedPillarPositions) {
          const pBlock = this.bot.blockAt(new Vec3(pPos.x, pPos.y, pPos.z));
          if (pBlock && pBlock.name !== 'air') {
            try {
              console.log(`   [PillarClean] Removing temporary pillar block at (${pPos.x}, ${pPos.y}, ${pPos.z})`);
              await this.bot.lookAt(new Vec3(pPos.x + 0.5, pPos.y + 0.5, pPos.z + 0.5), true);
              await this.bot.dig(pBlock);
              await new Promise((r) => setTimeout(r, 300));
            } catch {
              // Ignore cleanup errors
            }
          }
        }
      }
    }
  }

  public isKnownItem(itemName: string): boolean {
    return Boolean(this.bot.registry?.itemsByName?.[itemName]);
  }

  // Crafts the item (including intermediates and crafting table) until the target inventory amount is reached.
  public async craftItem(itemName: string, count: number, signal: AbortSignal): Promise<void> {
    this.continuousFollowActive = false;
    await this.ensureItem(itemName, this.getInventoryItemCount(itemName) + count, signal, 0);
  }

  public async eatFood(
    itemName: string | null,
    signal: AbortSignal,
  ): Promise<{ item: string; foodBefore: number; foodAfter: number }> {
    const UNSAFE = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']);
    const foods = this.bot.registry.foodsByName ?? {};
    const items: any[] = (this.bot.inventory?.items() ?? []).filter((i: any) => foods[i.name]);
    let chosen: any;
    if (itemName) {
      chosen = items.find((i) => i.name === itemName);
      if (!chosen) throw new Error(`No ${itemName} in inventory.`);
    } else {
      chosen = items
        .filter((i) => !UNSAFE.has(i.name))
        .sort((a, b) => (foods[b.name].foodPoints ?? 0) - (foods[a.name].foodPoints ?? 0))[0];
      if (!chosen) throw new Error('No safe food in inventory.');
    }
    const foodBefore: number = this.bot.food ?? 0;
    const alwaysEdible = new Set(['golden_apple', 'enchanted_golden_apple', 'chorus_fruit', 'milk_bucket']);
    if (foodBefore >= 20 && !alwaysEdible.has(chosen.name)) {
      throw new Error('Not hungry (hunger bar is full); cannot eat in survival.');
    }
    if (signal.aborted) throw new Error('Eating cancelled.');
    const countBefore = this.rawCount(chosen.name);
    await this.bot.equip(chosen, 'hand');
    await this.bot.consume();
    // Inventory and hunger updates can arrive a moment after the consume packet.
    for (let i = 0; i < 10 && (this.bot.food ?? 0) <= foodBefore && this.rawCount(chosen.name) >= countBefore; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const foodAfter: number = this.bot.food ?? 0;
    if (foodAfter <= foodBefore && this.rawCount(chosen.name) >= countBefore) {
      throw new Error(`Eating ${chosen.name} could not be verified.`);
    }
    return { item: chosen.name, foodBefore, foodAfter };
  }

  public async placeBlock(blockName: string, signal: AbortSignal): Promise<Position> {
    this.continuousFollowActive = false;
    const target = this.placeTarget;
    this.placeTarget = null;
    if (this.rawCount(blockName) < 1) await this.ensureItem(blockName, 1, signal, 0);
    if (signal.aborted) throw new Error('Placing cancelled.');
    if (!target) {
      await this.placeNearby(blockName, signal);
      const p = this.bot.entity.position.floored();
      return { x: p.x, y: p.y, z: p.z };
    }
    const refVec = new Vec3(target.ref.x, target.ref.y, target.ref.z);
    const faceVec = new Vec3(target.face.x, target.face.y, target.face.z);
    const dest = refVec.plus(faceVec);
    const destBlock = this.bot.blockAt(dest);
    if (destBlock && !['air', 'cave_air', 'water', 'short_grass', 'grass', 'tall_grass', 'snow'].includes(destBlock.name)) {
      throw new Error(`Target spot (${dest.x}, ${dest.y}, ${dest.z}) is occupied by ${destBlock.name}.`);
    }
    // Stand within reach but not inside the target cell.
    if (this.bot.entity.position.distanceTo(dest) > 4) {
      await this.moveToPosition({ x: dest.x, y: dest.y, z: dest.z }, 3, signal);
    }
    const feet = this.bot.entity.position.floored();
    if (feet.equals(dest) || feet.offset(0, 1, 0).equals(dest)) {
      throw new Error('I am standing on the target spot; move the target or let me step away.');
    }
    const item = (this.bot.inventory?.items() ?? []).find((i: any) => i.name === blockName);
    if (!item) throw new Error(`No ${blockName} in inventory.`);
    await this.bot.equip(item, 'hand');
    await this.bot.lookAt(dest.offset(0.5, 0.5, 0.5), true);
    try {
      await this.bot.placeBlock(this.bot.blockAt(refVec), faceVec);
    } catch (err) {
      // mineflayer sometimes times out waiting for the block update even though placement succeeded.
      const after = this.bot.blockAt(dest);
      if (!after || after.name === 'air') throw err;
    }
    const placed = this.bot.blockAt(dest);
    if (!placed || placed.name === 'air') throw new Error('Block placement could not be verified.');
    return { x: dest.x, y: dest.y, z: dest.z };
  }

  private chestTarget: Position | null = null;

  public setChestTarget(target: Position | null): void {
    this.chestTarget = target;
  }

  public async transferWithChest(
    direction: 'put' | 'take',
    item: string,
    count: number | null,
    signal: AbortSignal,
  ): Promise<{ total: number; summary: string; chest: Position }> {
    this.continuousFollowActive = false;
    const target = this.chestTarget;
    this.chestTarget = null;
    if (target) return this.transferWithOneChest(target, direction, item, count, signal);
    const CONTAINERS = ['chest', 'trapped_chest', 'barrel'];
    const ids = CONTAINERS.map((n) => this.bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined);
    const bp = this.bot.entity.position;
    const found: any[] = (this.bot.findBlocks({ matching: ids, maxDistance: 16, count: 6 }) ?? []).sort(
      (a: any, b: any) => a.distanceTo(bp) - b.distanceTo(bp),
    );
    if (found.length === 0) throw new Error('No chest within 16 blocks.');
    // Putting uses the nearest chest; taking checks nearby chests until one has the item.
    let last: { total: number; summary: string; chest: Position } | null = null;
    for (const v of direction === 'put' ? found.slice(0, 1) : found) {
      last = await this.transferWithOneChest({ x: v.x, y: v.y, z: v.z }, direction, item, count, signal);
      if (last.total > 0) return last;
    }
    return last!;
  }

  private async transferWithOneChest(
    chestPos: Position,
    direction: 'put' | 'take',
    item: string,
    count: number | null,
    signal: AbortSignal,
  ): Promise<{ total: number; summary: string; chest: Position }> {
    const CONTAINERS = ['chest', 'trapped_chest', 'barrel'];
    const vec = new Vec3(chestPos.x, chestPos.y, chestPos.z);
    if (this.bot.entity.position.distanceTo(vec) > 3.5) await this.moveToPosition(chestPos, 2, signal);
    const block = this.bot.blockAt(vec);
    if (!block || !CONTAINERS.includes(block.name)) {
      throw new Error(`No chest at (${chestPos.x}, ${chestPos.y}, ${chestPos.z}).`);
    }
    if (signal.aborted) throw new Error('Chest transfer cancelled.');

    const container = await this.bot.openContainer(block);
    this.activeContainer = container;
    const moved = new Map<string, number>();
    try {
      const source: any[] = direction === 'put' ? this.bot.inventory.items() : container.containerItems();
      const ARMOR = /_(helmet|chestplate|leggings|boots)$|^shield$/;
      const matching = source.filter((i: any) => item === 'all' || i.name === item || (item === 'armor' && ARMOR.test(i.name)));
      // Group by type so deposit/withdraw is called once per item type.
      const byType = new Map<number, { name: string; total: number }>();
      for (const it of matching) {
        const e = byType.get(it.type) ?? { name: it.name, total: 0 };
        e.total += it.count;
        byType.set(it.type, e);
      }
      let remaining = count ?? Infinity;
      for (const [type, { name, total }] of byType) {
        if (signal.aborted) throw new Error('Chest transfer cancelled.');
        if (remaining <= 0) break;
        const amount = Math.min(total, remaining);
        const before = this.rawCount(name);
        try {
          if (direction === 'put') await container.deposit(type, null, amount);
          else await container.withdraw(type, null, amount);
        } catch (err) {
          console.log(`   [Chest] ${direction} ${name} x${amount} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        const delta = Math.abs(this.rawCount(name) - before);
        if (delta > 0) {
          moved.set(name, delta);
          remaining -= delta;
        }
      }
    } finally {
      try {
        container.close();
      } catch {
        // Close errors are swallowed.
      }
      this.activeContainer = null;
    }
    const total = [...moved.values()].reduce((a, b) => a + b, 0);
    const summary = [...moved].map(([n, c]) => `${c} ${n}`).join(', ');
    return { total, summary, chest: chestPos };
  }

  // Scans notable blocks around the bot and partitions them strictly by Line-of-Sight (LoS).
  public getSurroundingsScan(radius = 12): { visible: ScannedBlock[]; hidden: ScannedBlock[] } {
    const origin = this.bot.entity?.position;
    if (!origin) return { visible: [], hidden: [] };
    const found: any[] =
      this.bot.findBlocks({
        matching: (b: any) => Boolean(b && categoryOf(b.name)),
        maxDistance: radius,
        count: 400,
      }) ?? [];
    const visible: ScannedBlock[] = [];
    const hidden: ScannedBlock[] = [];
    for (const v of found) {
      const b = this.bot.blockAt(v);
      if (!b) continue;
      const entry: ScannedBlock = { name: b.name, position: { x: v.x, y: v.y, z: v.z } };
      if (this.hasLineOfSightToBlock(b)) {
        visible.push(entry);
      } else {
        hidden.push(entry);
      }
    }
    return { visible, hidden };
  }

  // Scans notable visible blocks around the bot (wall-occluded blocks are never leaked to the LLM).
  public describeSurroundings(radius = 12): string {
    const origin = this.bot.entity?.position;
    if (!origin) return 'unknown';
    const { visible } = this.getSurroundingsScan(radius);
    const o = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
    const lines = summarizeSurroundings(o, visible);
    // Indoors heuristic: a solid block within 6 above the bot's head.
    let roof = false;
    for (let dy = 2; dy <= 6 && !roof; dy++) {
      const above = this.bot.blockAt(origin.offset(0, dy, 0));
      if (above && above.boundingBox === 'block' && !/leaves$/.test(above.name)) roof = true;
    }
    const standing = this.bot.blockAt(origin.offset(0, -1, 0))?.name ?? 'unknown';
    const header = `Bot is ${roof ? 'under a roof (likely indoors)' : 'outdoors'}, standing on ${standing}.`;
    return [header, ...(lines.length > 0 ? lines : ['- nothing notable within ' + radius + ' blocks'])].join('\n');
  }

  public async approachTarget(
    target: string,
    signal: AbortSignal,
  ): Promise<{ name: string; position: Position; distance: number }> {
    this.continuousFollowActive = false;
    let pos: Position | null = null;
    let name = target;
    if (target === 'player') {
      const p = this.getAuthorizedPlayerState();
      if (!p || !p.visible) throw new Error('I cannot see you.');
      pos = { x: Math.floor(p.position.x), y: Math.floor(p.position.y), z: Math.floor(p.position.z) };
      name = 'you';
    } else if (target === 'looked_at') {
      const l = this.getLookedAtBlock();
      if (!l) throw new Error('I cannot see what you are looking at.');
      pos = l.position;
      name = l.name;
    } else {
      const kindRe = SURROUNDING_CATEGORIES.find(([label]) => label.split(/[ /]/).includes(target) || label === target)?.[1];
      const re = kindRe ?? new RegExp(`^${target}$`);
      const bp = this.bot.entity.position;
      const found: any[] = (this.bot.findBlocks({ matching: (b: any) => Boolean(b && re.test(b.name)), maxDistance: 32, count: 64 }) ?? [])
        .sort((a: any, b: any) => a.distanceTo(bp) - b.distanceTo(bp));
      if (found.length === 0) throw new Error(`No ${target} within 32 blocks.`);
      const v = found[0];
      pos = { x: v.x, y: v.y, z: v.z };
      name = this.bot.blockAt(v)?.name ?? target;
    }
    try {
      await this.moveToPosition(pos, 2, signal);
    } catch (err) {
      if (signal.aborted) throw err;
    }
    const e = this.bot.entity.position;
    const distance = Math.hypot(e.x - (pos.x + 0.5), e.y - pos.y, e.z - (pos.z + 0.5));
    return { name, position: pos, distance };
  }

  private gazeTimer: ReturnType<typeof setInterval> | null = null;

  public stopGazeTracking(): void {
    this.stopGaze();
  }

  private stopGaze(): void {
    if (this.gazeTimer) clearInterval(this.gazeTimer);
    this.gazeTimer = null;
  }

  public async lookAtTarget(target: string, signal: AbortSignal, keep = false): Promise<string> {
    this.stopGaze();
    if (signal.aborted) throw new Error('Look cancelled.');
    let point: any;
    let name = target;
    if (target === 'player') {
      const ent = this.bot.players?.[this.authorizedPlayer]?.entity;
      if (!ent) throw new Error('I cannot see you.');
      point = ent.position.offset(0, ent.height ?? 1.62, 0);
      name = 'you';
    } else if (target === 'looked_at') {
      const l = this.getLookedAtBlock();
      if (!l) throw new Error('I cannot see what you are looking at.');
      point = new Vec3(l.position.x + 0.5, l.position.y + 0.5, l.position.z + 0.5);
      name = l.name;
    } else {
      const re = SURROUNDING_CATEGORIES.find(([label]) => label.split(/[ /]/).includes(target) || label === target)?.[1] ?? new RegExp(`^${target}$`);
      const v = this.bot.findBlock({ matching: (b: any) => Boolean(b && re.test(b.name)), maxDistance: 32 });
      if (!v) throw new Error(`No ${target} within 32 blocks.`);
      point = v.position.offset(0.5, 0.5, 0.5);
      name = v.name;
    }
    this.continuousFollowActive = false;
    this.bot.pathfinder?.setGoal(null);
    await this.bot.lookAt(point, true);
    if (keep && target === 'player') {
      // Keep tracking the player's head until another action or stop clears it.
      this.gazeTimer = setInterval(() => {
        const ent = this.bot.players?.[this.authorizedPlayer]?.entity;
        if (ent) void this.bot.lookAt(ent.position.offset(0, ent.height ?? 1.62, 0), true).catch(() => undefined);
      }, 200);
    }
    return name;
  }

  // Builds a block matcher (and optional entity matcher) for a find target.
  private findMatcher(target: string): { block?: (b: any) => boolean; entity?: (e: any) => boolean; label: string } {
    const surfaceY = Math.floor(this.bot.entity?.position?.y ?? 64);
    switch (target) {
      case 'cave':
        // Generated caves contain cave_air; prefer openings near the bot's height.
        return { label: 'cave', block: (b: any) => b?.name === 'cave_air' && b.position && b.position.y >= surfaceY - 24 };
      case 'village':
        return {
          label: 'village',
          block: (b: any) => Boolean(b && /^(bell|composter|lectern)$|_bed$/.test(b.name)),
          entity: (e: any) => e?.name === 'villager',
        };
      case 'tree':
        return { label: 'tree', block: (b: any) => Boolean(b && /_log$/.test(b.name)) };
      default: {
        const re =
          SURROUNDING_CATEGORIES.find(([label]) => label.split(/[ /]/).includes(target) || label === target)?.[1] ??
          (this.bot.registry.blocksByName[target] ? new RegExp(`^${target}$`) : null);
        if (re) return { label: target, block: (b: any) => Boolean(b && re.test(b.name)) };
        if (this.bot.registry.entitiesByName?.[target]) return { label: target, entity: (e: any) => e?.name === target };
        throw new Error(`I do not know how to find "${target}".`);
      }
    }
  }

  private scanFor(m: ReturnType<LiveMineflayerWorldAdapter['findMatcher']>): Position | null {
    const bp = this.bot.entity.position;
    if (m.entity) {
      const ent: any = Object.values(this.bot.entities ?? {})
        .filter((e: any) => e && e !== this.bot.entity && m.entity!(e))
        .sort((a: any, b: any) => a.position.distanceTo(bp) - b.position.distanceTo(bp))[0];
      if (ent) return { x: Math.floor(ent.position.x), y: Math.floor(ent.position.y), z: Math.floor(ent.position.z) };
    }
    if (m.block) {
      const v = this.bot.findBlock({ matching: m.block, maxDistance: 64, useExtraInfo: true });
      if (v) return { x: v.position.x, y: v.position.y, z: v.position.z };
    }
    return null;
  }

  public async findAndGoTo(
    target: string,
    radius: number,
    signal: AbortSignal,
  ): Promise<{ name: string; position: Position; distance: number }> {
    this.continuousFollowActive = false;
    const m = this.findMatcher(target);
    const start = this.bot.entity.position.clone();
    let found = this.scanFor(m);
    // Explore in an outward square spiral, rescanning after each leg.
    const step = 32;
    let ring = 1;
    while (!found && ring * step <= radius) {
      for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]] as const) {
        if (signal.aborted) throw new Error('Search cancelled.');
        const goal = { x: Math.floor(start.x + dx * ring * step), y: Math.floor(start.y), z: Math.floor(start.z + dz * ring * step) };
        console.log(`   [Find] exploring for ${m.label} toward (${goal.x}, ${goal.z})`);
        try {
          await this.moveToPosition(goal, 6, signal);
        } catch (err) {
          if (signal.aborted) throw err;
        }
        found = this.scanFor(m);
        if (found) break;
      }
      ring++;
    }
    if (!found) throw new Error(`No ${m.label} found within ${radius} blocks.`);
    try {
      await this.moveToPosition(found, 2, signal);
    } catch (err) {
      if (signal.aborted) throw err;
    }
    const e = this.bot.entity.position;
    const distance = Math.hypot(e.x - (found.x + 0.5), e.y - found.y, e.z - (found.z + 0.5));
    return { name: m.label, position: found, distance };
  }

  public isKnownBlock(blockName: string): boolean {
    return Boolean(this.bot.registry?.blocksByName?.[blockName]);
  }

  // Raycasts from the authorized player's eye along their view direction to find the first solid block.
  public getLookedAtBlock(): { name: string; position: Position; face: Position | null } | null {
    const player = this.bot.players?.[this.authorizedPlayer]?.entity;
    if (!player || !player.position) return null;
    const { yaw, pitch } = player;
    const dir = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const eye = player.position.offset(0, 1.62, 0);
    const block = this.bot.world.raycast(eye, dir.normalize(), 32);
    if (!block || !block.position) return null;
    const FACES: number[][] = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
    const f = typeof block.face === 'number' ? FACES[block.face] : undefined;
    return {
      name: block.name,
      position: { x: block.position.x, y: block.position.y, z: block.position.z },
      face: f ? { x: f[0]!, y: f[1]!, z: f[2]! } : null,
    };
  }

  public async mineBlocks(blockName: string, count: number, signal: AbortSignal): Promise<number> {
    this.continuousFollowActive = false;
    const anchor = this.targetCollectionAnchor;
    this.targetCollectionAnchor = null;
    const blockId = this.bot.registry.blocksByName[blockName].id;
    let mined = 0;
    let failures = 0;
    let first: Position | null = anchor;

    while (mined < count) {
      if (signal.aborted) throw new Error('Mining cancelled.');
      let targetVec: any;
      if (first) {
        targetVec = new Vec3(first.x, first.y, first.z);
        first = null;
      } else {
        const found: any[] = this.bot.findBlocks({ matching: blockId, maxDistance: 32, count: 32 }) ?? [];
        const bp = this.bot.entity.position;
        targetVec = [...found].sort((a, b) => a.distanceTo(bp) - b.distanceTo(bp))[0];
      }
      if (!targetVec) throw new Error(`No more ${blockName} nearby (${mined}/${count}).`);
      const block = this.bot.blockAt(targetVec);
      if (!block || block.name !== blockName) continue;

      try {
        // Logs use the existing tree-chopping flow.
        if (isLogBlockOrItem(blockName)) {
          const before = this.rawCount(blockName);
          await this.mineAndCollectOakLog({ x: targetVec.x, y: targetVec.y, z: targetVec.z }, signal);
          mined += Math.max(1, this.rawCount(blockName) - before);
          continue;
        }
        await this.equipHarvestTool(block, signal, 0);
        await this.moveToPosition({ x: targetVec.x, y: targetVec.y, z: targetVec.z }, 3, signal);
        await this.bot.lookAt(targetVec.offset(0.5, 0.5, 0.5), true);
        await this.bot.dig(this.bot.blockAt(targetVec));
        const after = this.bot.blockAt(targetVec);
        if (after && after.name === blockName) throw new Error('Could not break the block.');
        mined++;
        // Pick up the dropped item.
        const drop: any = Object.values(this.bot.entities ?? {}).find(
          (e: any) => e?.name === 'item' && e.position && e.position.distanceTo(targetVec) <= 4,
        );
        if (drop) {
          try {
            await this.moveToPosition({ x: drop.position.x, y: drop.position.y, z: drop.position.z }, 0.5, signal);
          } catch {
            // Could not reach the item.
          }
        }
      } catch (err) {
        if (signal.aborted) throw err;
        if (++failures > 3) throw err;
      }
    }
    return mined;
  }

  public canSmelt(itemName: string): boolean {
    return SMELT_RECIPES[itemName] !== undefined;
  }

  // Prepare input + fuel, find/craft/place a furnace, smelt and take the output.
  public async smeltItem(itemName: string, count: number, signal: AbortSignal): Promise<void> {
    this.continuousFollowActive = false;
    const inputs = SMELT_RECIPES[itemName];
    if (!inputs) throw new Error(`${itemName} cannot be smelted.`);
    const itemReg = this.bot.registry.itemsByName[itemName];

    // 1. Input: pick the one most present in inventory; otherwise craft/gather the first.
    const input = [...inputs].sort((a, b) => this.rawCount(b) - this.rawCount(a))[0]!;
    const inputItemName = this.rawCount(input) > 0 ? input : inputs[0]!;
    await this.ensureItem(inputItemName, count, signal, 0);

    // 2. Fuel: coal/charcoal, otherwise wood.
    const fuel = await this.prepareFuel(count, inputItemName, signal);

    // 3. Furnace.
    const furnaceId = this.bot.registry.blocksByName['furnace'].id;
    const findFurnace = () => this.bot.findBlock({ matching: furnaceId, maxDistance: 32 });
    let furnaceBlock = findFurnace();
    if (!furnaceBlock) {
      await this.ensureItem('furnace', 1, signal, 0);
      await this.placeNearby('furnace', signal);
      furnaceBlock = findFurnace();
      if (!furnaceBlock) throw new Error('Could not place the furnace.');
    }
    const pos = this.getBotState().position;
    const fp = furnaceBlock.position;
    if (Math.hypot(fp.x - pos.x, fp.y - pos.y, fp.z - pos.z) > 3.5) {
      await this.moveToPosition({ x: fp.x, y: fp.y, z: fp.z }, 2, signal);
    }

    // 4. Smelting.
    const target = this.rawCount(itemName) + count;
    const furnace = await this.bot.openFurnace(furnaceBlock);
    this.activeContainer = furnace;
    try {
      await furnace.putInput(this.bot.registry.itemsByName[inputItemName].id, null, count);
      await furnace.putFuel(this.bot.registry.itemsByName[fuel.name].id, null, fuel.amount);
      const start = Date.now();
      const deadline = start + count * 11000 + 15000;
      while (this.rawCount(itemName) < target) {
        if (signal.aborted) throw new Error('Smelt cancelled.');
        if (Date.now() > deadline) throw new Error('Furnace timed out.');
        await new Promise((r) => setTimeout(r, 1000));
        if (furnace.outputItem()) await furnace.takeOutput();
        if (Date.now() - start > 4000 && (furnace.fuel ?? 0) <= 0 && furnace.inputItem() && !furnace.outputItem()) {
          throw new Error('Ran out of fuel; smelting incomplete.');
        }
      }
    } finally {
      try {
        furnace.close();
      } catch {
        // Close errors are swallowed.
      }
      this.activeContainer = null;
    }
    void itemReg;
  }

  // Prepares enough fuel in inventory; otherwise gathers wood.
  private async prepareFuel(count: number, inputName: string, signal: AbortSignal): Promise<{ name: string; amount: number }> {
    const pick = (): { name: string; amount: number } | null => {
      for (const [name, per] of FUEL_ITEMS) {
        if (name === inputName) continue;
        const have = this.rawCount(name);
        if (have > 0) return { name, amount: Math.min(have, Math.ceil(count / per)) };
      }
      const wood = (this.bot.inventory?.items() ?? []).find(
        (i: any) => (i.name.endsWith('_planks') || i.name.endsWith('_log')) && i.name !== inputName,
      );
      if (wood) return { name: wood.name, amount: Math.min(this.rawCount(wood.name), Math.ceil(count / WOOD_FUEL_PER_ITEM)) };
      return null;
    };
    let fuel = pick();
    const needed = Math.ceil(count / WOOD_FUEL_PER_ITEM);
    if (!fuel || (FUEL_ITEMS.every(([n]) => n !== fuel!.name) && fuel.amount < needed)) {
      try {
        await this.ensureItem('oak_log', this.rawCount('oak_log') + needed, signal, 0);
      } catch (err) {
        if (signal.aborted) throw err;
        // Other wood types gathered can still be used as fuel.
      }
      fuel = pick();
    }
    if (!fuel) throw new Error('No fuel found (coal or wood required).');
    return fuel;
  }

  private rawCount(name: string): number {
    return (this.bot.inventory?.items() ?? [])
      .filter((i: any) => i.name === name)
      .reduce((sum: number, i: any) => sum + (typeof i.count === 'number' ? i.count : 0), 0);
  }

  private async ensureItem(name: string, targetTotal: number, signal: AbortSignal, depth: number): Promise<void> {
    if (signal.aborted) throw new Error('Craft cancelled.');
    if (this.rawCount(name) >= targetTotal) return;
    if (depth > 6) throw new Error(`Crafting chain too deep (${name}).`);
    const item = this.bot.registry?.itemsByName?.[name];
    if (!item) throw new Error(`Unknown item: ${name}.`);

    // Raw material (no recipe): if it is a log, gather from a visible tree.
    const allRecipes: any[] = this.bot.recipesAll(item.id, null, true) ?? [];
    if (name.endsWith('_log')) {
      await this.gatherLogs(name, targetTotal, signal);
      return;
    }
    if (allRecipes.length === 0) {
      await this.gatherItem(name, targetTotal, signal, depth);
      return;
    }

    // Try recipes with the fewest missing ingredients first.
    const score = (recipe: any): number => {
      let penalty = 0;
      for (const d of recipe.delta ?? []) {
        if (d.count >= 0) continue;
        const ing = this.bot.registry.items[d.id]?.name as string | undefined;
        if (!ing) continue;
        const need = -d.count;
        if (this.rawCount(ing) >= need) continue;
        penalty += 1;
        if (ing.endsWith('_planks') && this.rawCount(ing.replace('_planks', '_log')) > 0) penalty -= 0.5;
      }
      return penalty;
    };
    // If the bot already holds wood, only use recipes of the wood types it holds (never chop other types).
    const woodType = (n: string): string | null => {
      const m = n.match(/^(?:stripped_)?(.+?)_(log|wood|planks)$/);
      return m ? m[1]! : null;
    };
    const heldWoods = new Set(
      (this.bot.inventory?.items() ?? []).map((i: any) => woodType(i.name)).filter((w: string | null): w is string => w !== null),
    );
    const usesOnlyHeldWood = (recipe: any): boolean =>
      (recipe.delta ?? []).every((d: any) => {
        if (d.count >= 0) return true;
        const w = woodType(this.bot.registry.items[d.id]?.name ?? '');
        return w === null || heldWoods.has(w);
      });
    const woodFiltered = heldWoods.size > 0 ? allRecipes.filter(usesOnlyHeldWood) : allRecipes;
    const candidates = woodFiltered.length > 0 ? woodFiltered : allRecipes;
    const ordered = [...candidates].sort((a, b) => score(a) - score(b)).slice(0, 8);

    let lastError: unknown = new Error(`No suitable recipe found for ${name}.`);
    for (const recipe of ordered) {
      try {
        const resultCount: number = recipe.result?.count ?? 1;
        const crafts = Math.ceil((targetTotal - this.rawCount(name)) / resultCount);
        // Workbench first, so placing it cannot consume planks reserved for this recipe.
        const table = recipe.requiresTable ? await this.getCraftingTable(signal, depth) : null;
        // Prepare ingredients. Crafting one ingredient can consume another (sticks use planks),
        // so re-check every ingredient until all are present at once.
        const needs: Array<[string, number]> = (recipe.delta ?? [])
          .filter((d: any) => d.count < 0)
          .map((d: any) => [this.bot.registry.items[d.id]?.name as string, -d.count * crafts]);
        // Sticks/intermediates first, raw planks last.
        needs.sort((a, b) => Number(a[0].endsWith('_planks')) - Number(b[0].endsWith('_planks')));
        for (let pass = 0; pass < 4; pass++) {
          const missing = needs.filter(([ing, n]) => this.rawCount(ing) < n);
          if (missing.length === 0) break;
          for (const [ing, n] of missing) await this.ensureItem(ing, n, signal, depth + 1);
        }
        const stillMissing = needs.filter(([ing, n]) => this.rawCount(ing) < n);
        if (stillMissing.length > 0) {
          throw new Error(`Missing ingredients for ${name}: ${stillMissing.map(([i, n]) => `${i} ${this.rawCount(i)}/${n}`).join(', ')}`);
        }
        console.log(`   [Craft] ${name} x${crafts}: ingredients ready (${needs.map(([i, n]) => `${i} ${n}`).join(', ')})`);
        if (signal.aborted) throw new Error('Craft cancelled.');
        // Gathering may have moved the bot; walk back to the workbench before crafting.
        if (table) {
          const p = this.getBotState().position;
          const t = table.position;
          if (Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z) > 3.5) {
            await this.moveToPosition({ x: t.x, y: t.y, z: t.z }, 2, signal);
          }
        }
        const before = this.rawCount(name);
        await this.bot.craft(recipe, crafts, table ?? undefined);
        if (this.rawCount(name) > before) return;
        lastError = new Error(`${name} was crafted but not added to inventory.`);
      } catch (err) {
        if (signal.aborted) throw err;
        console.log(`   [Craft] recipe for ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
        lastError = err;
      }
    }
    // If recipes fail and the item drops from a block, try mining it.
    if (this.lootSources(name).length > 0) {
      try {
        await this.gatherItem(name, targetTotal, signal, depth);
        return;
      } catch (err) {
        if (signal.aborted) throw err;
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  // Names of blocks that drop this item (without silk touch).
  private lootSources(itemName: string): string[] {
    const loot: any[] = this.bot.registry?.blockLootArray ?? [];
    return loot
      .filter((l) => (l.drops ?? []).some((d: any) => d.item === itemName && !d.silkTouch))
      .map((l) => l.block as string)
      .filter((b) => Boolean(this.bot.registry.blocksByName[b]));
  }

  // Mines suitable nearby blocks (preparing the required tool) to gather the item.
  private async gatherItem(name: string, targetTotal: number, signal: AbortSignal, depth: number): Promise<void> {
    const sources = this.lootSources(name);
    if (sources.length === 0) {
      throw new Error(`No recipe or mining source for ${name} (smelting may be required).`);
    }
    const ids = sources.map((b) => this.bot.registry.blocksByName[b].id);
    let guard = 0;
    while (this.rawCount(name) < targetTotal && guard++ < 64) {
      if (signal.aborted) throw new Error('Craft cancelled.');
      const found: any[] = this.bot.findBlocks({ matching: ids, maxDistance: 32, count: 16 }) ?? [];
      const bp = this.bot.entity.position;
      const target = [...found].sort((a, b) => a.distanceTo(bp) - b.distanceTo(bp))[0];
      if (!target) throw new Error(`No ${sources[0]} found nearby (for ${name}).`);
      const block = this.bot.blockAt(target);
      if (!block) continue;
      await this.equipHarvestTool(block, signal, depth);
      await this.moveToPosition({ x: target.x, y: target.y, z: target.z }, 3, signal);
      const before = this.rawCount(name);
      await this.bot.lookAt(target.offset(0.5, 0.5, 0.5), true);
      await this.bot.dig(this.bot.blockAt(target));
      const start = Date.now();
      while (Date.now() - start < 2500 && this.rawCount(name) <= before) {
        if (signal.aborted) throw new Error('Craft cancelled.');
        const drop: any = Object.values(this.bot.entities ?? {}).find(
          (e: any) => e?.name === 'item' && e.position && e.position.distanceTo(target) <= 5,
        );
        if (drop) {
          try {
            await this.moveToPosition({ x: drop.position.x, y: drop.position.y, z: drop.position.z }, 1, signal);
          } catch {
            // Could not reach the dropped item; wait and retry.
          }
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (this.rawCount(name) < targetTotal) throw new Error(`Could not gather enough ${name}.`);
  }

  // Crafts/equips the tool required to mine the block.
  private async equipHarvestTool(block: any, signal: AbortSignal, depth: number): Promise<void> {
    const tools: Record<string, true> | null = block.harvestTools ?? null;
    if (tools && Object.keys(tools).length > 0) {
      const toolNames = Object.keys(tools)
        .map((id) => this.bot.registry.items[Number(id)]?.name as string | undefined)
        .filter((n): n is string => Boolean(n));
      const tierRank = (n: string) => ['wooden', 'stone', 'golden', 'iron', 'diamond', 'netherite'].findIndex((t) => n.startsWith(t));
      toolNames.sort((a, b) => tierRank(a) - tierRank(b));
      let have = toolNames.find((n) => this.rawCount(n) > 0);
      if (!have) {
        let lastErr: unknown = new Error(`Could not craft the required tool for ${block.name}.`);
        for (const n of toolNames) {
          try {
            await this.ensureItem(n, 1, signal, depth + 1);
            have = n;
            break;
          } catch (err) {
            if (signal.aborted) throw err;
            lastErr = err;
          }
        }
        if (!have) throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
      }
      const toolItem = (this.bot.inventory?.items() ?? []).find((i: any) => i.name === have);
      if (toolItem) await this.bot.equip(toolItem, 'hand');
    }
  }

  private async gatherLogs(name: string, targetTotal: number, signal: AbortSignal): Promise<void> {
    let guard = 0;
    while (this.rawCount(name) < targetTotal && guard++ < 24) {
      if (signal.aborted) throw new Error('Craft cancelled.');
      const logs = this.findVisibleOakLogs();
      if (logs.length === 0) throw new Error('No visible trees; could not gather wood for materials.');
      const botPos = this.getBotState().position;
      const nearest = [...logs].sort(
        (a, b) => Math.hypot(a.x - botPos.x, a.y - botPos.y, a.z - botPos.z) -
          Math.hypot(b.x - botPos.x, b.y - botPos.y, b.z - botPos.z),
      )[0]!;
      await this.mineAndCollectOakLog(nearest, signal);
      // If a different wood type was gathered (e.g. birch), any log counts instead of the target type.
      if (this.rawCount(name) < targetTotal) {
        const anyLogs = (this.bot.inventory?.items() ?? []).filter((i: any) => isLogBlockOrItem(i.name));
        if (anyLogs.length > 0 && !anyLogs.some((i: any) => i.name === name)) {
          throw new Error(`Gathered a different wood type instead of ${name}; recipe selection will be retried.`);
        }
      }
    }
  }

  private async getCraftingTable(signal: AbortSignal, depth: number): Promise<any> {
    const tableId = this.bot.registry.blocksByName['crafting_table'].id;
    const find = () => this.bot.findBlock({ matching: tableId, maxDistance: 32 });
    let table = find();
    if (!table) {
      await this.ensureItem('crafting_table', 1, signal, depth + 1);
      await this.placeCraftingTable(signal);
      table = find();
      if (!table) throw new Error('Could not place the crafting table.');
    }
    const botPos = this.getBotState().position;
    const dist = Math.hypot(table.position.x - botPos.x, table.position.y - botPos.y, table.position.z - botPos.z);
    if (dist > 3.5) {
      await this.moveToPosition({ x: table.position.x, y: table.position.y, z: table.position.z }, 2, signal);
    }
    return table;
  }

  private async placeCraftingTable(signal: AbortSignal): Promise<void> {
    await this.placeNearby('crafting_table', signal);
  }

  private async placeNearby(blockItemName: string, signal: AbortSignal): Promise<void> {
    const placeItem = (this.bot.inventory?.items() ?? []).find((i: any) => i.name === blockItemName);
    if (!placeItem) throw new Error(`No ${blockItemName} in inventory.`);
    await this.bot.equip(placeItem, 'hand');
    const base = this.bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [0, 2]] as const) {
      if (signal.aborted) throw new Error('Craft cancelled.');
      const ground = this.bot.blockAt(base.offset(dx, -1, dz));
      const above = this.bot.blockAt(base.offset(dx, 0, dz));
      const head = this.bot.blockAt(base.offset(dx, 1, dz));
      if (!ground || ground.boundingBox !== 'block' || !above || above.name !== 'air' || !head || head.name !== 'air') continue;
      try {
        await this.bot.placeBlock(ground, new Vec3(0, 1, 0));
        return;
      } catch {
        // Try the next position.
      }
    }
    throw new Error(`No suitable spot found for ${blockItemName}.`);
  }

  public getInventoryItemCount(itemName: string): number {
    const items: any[] = this.bot.inventory?.items() ?? [];
    if (itemName === 'oak_log') {
      const realCount = items
        .filter((item) => isLogBlockOrItem(item.name))
        .reduce((sum, item) => sum + (typeof item.count === 'number' ? item.count : 0), 0);
      return realCount;
    }
    return items
      .filter((item) => item.name === itemName)
      .reduce((sum, item) => sum + (typeof item.count === 'number' ? item.count : 0), 0);
  }

  // In creative mode, actually adds the item for the broken block to the inventory.
  // Writes to a non-full stack of the same item if present, otherwise the first empty slot.
  private async injectCreativeItem(itemName: string): Promise<boolean> {
    const creative = (this.bot as any).creative;
    const itemId = (this.bot as any).registry?.itemsByName?.[itemName]?.id;
    if (!creative?.setInventorySlot || typeof itemId !== 'number') return false;
    try {
      const ItemLoader = (await import('prismarine-item')).default as any;
      const Item = ItemLoader(this.bot.version);
      const slots: any[] = this.bot.inventory?.slots ?? [];
      // Inventory slots: 9-44 (main inventory + hotbar).
      let targetSlot = -1;
      let nextCount = 1;
      for (let i = 9; i <= 44; i++) {
        const s = slots[i];
        if (s && s.type === itemId && s.count < (s.stackSize ?? 64)) {
          targetSlot = i;
          nextCount = s.count + 1;
          break;
        }
      }
      if (targetSlot === -1) {
        for (let i = 9; i <= 44; i++) {
          if (!slots[i]) {
            targetSlot = i;
            break;
          }
        }
      }
      if (targetSlot === -1) return false;
      await creative.setInventorySlot(targetSlot, new Item(itemId, nextCount));
      await new Promise((r) => setTimeout(r, 100));
      return true;
    } catch (err) {
      console.warn('[CreativeItem] Could not inject collected item:', err);
      return false;
    }
  }

  public isInventoryFull(): boolean {
    if (typeof this.bot.inventory?.emptySlotCount === 'function') {
      return this.bot.inventory.emptySlotCount() === 0;
    }
    return false;
  }

  public findVisibleChestNear(center: Position, maxRadiusBlocks = NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS): any | null {
    const isContainer = (b: any): boolean =>
      Boolean(b && (b.name === 'chest' || b.name === 'trapped_chest' || b.name === 'barrel'));

    const exactBlock = this.bot.blockAt(new Vec3(center.x, center.y, center.z));
    if (isContainer(exactBlock) && this.hasLineOfSightToBlock(exactBlock)) {
      return exactBlock;
    }

    if (!this.bot.entity) return null;

    const positions: Vec3[] = this.bot.findBlocks({
      matching: (b: any) => isContainer(b),
      maxDistance: Math.min(this.maxDistanceBlocks, Math.max(maxRadiusBlocks + 4, 10)),
      count: 24,
    });

    const candidates: VisibleChestCandidate[] = [];
    for (const vec of positions) {
      const block = this.bot.blockAt(vec);
      if (!block) continue;
      candidates.push({
        position: { x: vec.x, y: vec.y, z: vec.z },
        visible: this.hasLineOfSightToBlock(block),
      });
    }

    const bestPos = selectNearestVisibleChest(center, candidates, maxRadiusBlocks);
    if (!bestPos) return null;
    return this.bot.blockAt(new Vec3(bestPos.x, bestPos.y, bestPos.z));
  }

  public async openChestSession(chestPosition: Position, signal: AbortSignal): Promise<ChestSession> {
    if (signal.aborted) throw new Error('Opening chest cancelled.');
    this.continuousFollowActive = false;
    await this.moveToPosition(chestPosition, 2, signal);

    const block = this.findVisibleChestNear(chestPosition, NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS);
    if (!block) {
      throw new Error(
        `No visible chest block found at or near (${chestPosition.x}, ${chestPosition.y}, ${chestPosition.z}).`,
      );
    }

    if (this.bot.entity && this.bot.entity.position.distanceTo(block.position) > 3.5) {
      await this.moveToPosition(
        { x: block.position.x, y: block.position.y, z: block.position.z },
        2,
        signal,
      );
      if (signal.aborted) throw new Error('Opening chest cancelled.');
    }

    const container = await this.bot.openContainer(block);
    this.activeContainer = container;

    return {
      getChestItemCount: (itemName: string): number => {
        const items: any[] = container.containerItems?.() ?? [];
        if (itemName === 'oak_log') {
          return items
            .filter((i) => isLogBlockOrItem(i.name))
            .reduce((sum, i) => sum + (typeof i.count === 'number' ? i.count : 0), 0);
        }
        return items
          .filter((i) => i.name === itemName)
          .reduce((sum, i) => sum + (typeof i.count === 'number' ? i.count : 0), 0);
      },
      depositItems: async (itemName: string, count: number): Promise<number> => {
        const matchingItems: any[] =
          itemName === 'oak_log'
            ? (this.bot.inventory?.items() ?? []).filter((i: any) => isLogBlockOrItem(i.name))
            : (this.bot.inventory?.items() ?? []).filter((i: any) => i.name === itemName);

        let remaining = count;
        let deposited = 0;
        for (const invItem of matchingItems) {
          if (remaining <= 0) break;
          const amount = Math.min(remaining, invItem.count);
          await container.deposit(invItem.type, null, amount);
          deposited += amount;
          remaining -= amount;
        }
        return deposited;
      },
      close: async (): Promise<void> => {
        try {
          container.close();
        } finally {
          if (this.activeContainer === container) {
            this.activeContainer = null;
          }
        }
      },
    };
  }

  // ===== Survival skills: attack, sleep, equip, give_item, use_block, farm, fish, build, pickup_items =====
  private useTarget: Position | null = null;
  private buildTarget: { ref: Position; face: Position } | null = null;
  private combatActive = false;
  private readonly behaviors: Record<BackgroundBehavior, boolean> = { self_defense: true, auto_eat: true };

  public setUseTarget(target: Position | null): void {
    this.useTarget = target;
  }

  public setBuildTarget(target: { ref: Position; face: Position } | null): void {
    this.buildTarget = target;
  }

  public isBehaviorEnabled(behavior: BackgroundBehavior): boolean {
    return this.behaviors[behavior];
  }

  public setBackgroundBehavior(behavior: BackgroundBehavior, enabled: boolean): boolean {
    this.behaviors[behavior] = enabled;
    return this.behaviors[behavior];
  }

  public isInCombat(): boolean {
    return this.combatActive;
  }

  public isKnownEntityType(entityName: string): boolean {
    return Boolean(this.bot.registry?.entitiesByName?.[entityName]);
  }

  // Short survival status lines for the model context.
  public getSurvivalSummary(): {
    health: string;
    food: string;
    time: string;
    raining: string;
    held: string;
    armor: string;
    entities: string;
  } {
    const t: number = this.bot.time?.timeOfDay ?? 0;
    const night = t >= 12542 && t <= 23460;
    const armorSlots: Array<[string, number]> = [['head', 5], ['torso', 6], ['legs', 7], ['feet', 8]];
    const armor = armorSlots
      .map(([label, idx]) => {
        const it = this.bot.inventory?.slots?.[idx];
        return it ? `${label}: ${it.name}` : null;
      })
      .filter((s): s is string => s !== null);
    const offHand = this.bot.inventory?.slots?.[45];
    const me = this.bot.entity?.position;
    const nearby: Array<{ text: string; d: number }> = [];
    let droppedItems = 0;
    if (me) {
      for (const e of Object.values(this.bot.entities ?? {}) as any[]) {
        if (!e || e === this.bot.entity || !e.position) continue;
        const d = me.distanceTo(e.position);
        if (d > 16) continue;
        if (e.name === 'item') {
          droppedItems++;
          continue;
        }
        if (e.name === 'experience_orb' || e.type === 'projectile' || e.type === 'orb') continue;
        const label = e.type === 'player' ? `player ${e.username ?? '?'}` : String(e.name ?? 'unknown');
        nearby.push({ text: `${label} ${d.toFixed(1)}m${isHostileMob(e) ? ' [hostile]' : ''}`, d });
      }
    }
    nearby.sort((a, b) => a.d - b.d);
    const entityText = nearby.slice(0, 15).map((n) => n.text);
    if (droppedItems > 0) entityText.push(`${droppedItems} dropped item(s)`);
    return {
      health: `${Math.round(this.bot.health ?? 0)}/20`,
      food: `${Math.round(this.bot.food ?? 0)}/20`,
      time: `${night ? 'night' : 'day'} (timeOfDay ${t})${this.bot.thunderState > 0 ? ', thunderstorm' : ''}`,
      raining: this.bot.isRaining ? 'yes' : 'no',
      held: `${this.bot.heldItem?.name ?? 'nothing'}${offHand ? ` (off-hand: ${offHand.name})` : ''}`,
      armor: armor.length > 0 ? armor.join(', ') : 'none',
      entities: entityText.length > 0 ? entityText.join(', ') : 'none',
    };
  }

  private inventorySnapshot(): Map<string, number> {
    const map = new Map<string, number>();
    for (const it of (this.bot.inventory?.items() ?? []) as any[]) {
      map.set(it.name, (map.get(it.name) ?? 0) + (it.count ?? 0));
    }
    return map;
  }

  // Positive (gain) or negative (loss) inventory change since the snapshot.
  private inventoryDelta(before: Map<string, number>, direction: 'gain' | 'loss'): { total: number; summary: string } {
    const after = this.inventorySnapshot();
    const names = new Set([...before.keys(), ...after.keys()]);
    const parts: string[] = [];
    let total = 0;
    for (const n of names) {
      const diff = (after.get(n) ?? 0) - (before.get(n) ?? 0);
      const amount = direction === 'gain' ? diff : -diff;
      if (amount > 0) {
        total += amount;
        parts.push(`${amount} ${n}`);
      }
    }
    return { total, summary: parts.join(', ') };
  }

  private totalItemCount(): number {
    return (this.bot.inventory?.items() ?? []).reduce((s: number, i: any) => s + (i.count ?? 0), 0);
  }

  private matchesAttackTarget(e: any, target: string): boolean {
    if (!e || e === this.bot.entity || !e.position || e.type === 'player') return false;
    const name = String(e.name ?? '');
    if (PROTECTED_MOB_TYPES.has(name)) return false;
    return target === 'hostile' ? isHostileMob(e) : name === target;
  }

  private findNearestTarget(target: string, maxDistance: number, ignore: ReadonlySet<number>): any | null {
    const me = this.bot.entity?.position;
    if (!me) return null;
    let best: any = null;
    let bestD = Infinity;
    for (const e of Object.values(this.bot.entities ?? {}) as any[]) {
      if (!this.matchesAttackTarget(e, target) || ignore.has(e.id)) continue;
      const d = me.distanceTo(e.position);
      if (d <= maxDistance && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  // Nearest hostile mob within the radius of the bot or the authorized player (self-defense trigger).
  public findThreat(radius: number): any | null {
    const me = this.bot.entity?.position;
    const player = this.bot.players?.[this.authorizedPlayer]?.entity;
    if (!me) return null;
    let best: any = null;
    let bestD = Infinity;
    for (const e of Object.values(this.bot.entities ?? {}) as any[]) {
      if (!this.matchesAttackTarget(e, 'hostile')) continue;
      const d = me.distanceTo(e.position);
      const dp = player?.position ? player.position.distanceTo(e.position) : Infinity;
      if ((d <= radius || dp <= radius) && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  // Equips the best melee weapon (sword > axe, higher tier first); optionally crafts a sword.
  private async equipBestWeapon(signal: AbortSignal, allowCraft: boolean): Promise<void> {
    const tiers = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'];
    const score = (n: string): number => {
      const tier = tiers.findIndex((t) => n.startsWith(t));
      if (n.endsWith('_sword')) return 100 - Math.max(tier, 0) * 10;
      if (n.endsWith('_axe')) return 40 - Math.max(tier, 0) * 5;
      return -1;
    };
    const pick = () =>
      ((this.bot.inventory?.items() ?? []) as any[])
        .filter((i) => score(i.name) >= 0)
        .sort((a, b) => score(b.name) - score(a.name))[0];
    let weapon = pick();
    if (!weapon && allowCraft) {
      const hasWood = ((this.bot.inventory?.items() ?? []) as any[]).some(
        (i) => i.name.endsWith('_planks') || isLogBlockOrItem(i.name),
      );
      const sword = this.rawCount('cobblestone') >= 2 ? 'stone_sword' : hasWood ? 'wooden_sword' : null;
      if (sword) {
        try {
          await this.ensureItem(sword, 1, signal, 0);
        } catch (err) {
          if (signal.aborted) throw err;
          console.log(`   [Attack] Could not craft ${sword}: ${err instanceof Error ? err.message : String(err)}`);
        }
        weapon = pick();
      }
    }
    if (weapon && this.bot.heldItem?.name !== weapon.name) {
      try {
        await this.bot.equip(weapon, 'hand');
      } catch {
        // Fight with whatever is in hand.
      }
    }
  }

  // Chases (optionally) and hits the entity until it disappears; killed = entity gone near the bot.
  private async fightEntity(
    entity: any,
    signal: AbortSignal,
    chase: boolean,
    maxMs: number,
  ): Promise<{ killed: boolean; at: any }> {
    const deadline = Date.now() + maxMs;
    let lastAttack = 0;
    let lastPos = entity.position.clone();
    try {
      for (;;) {
        if (signal.aborted) throw new Error('Attack cancelled.');
        const live = this.bot.entities?.[entity.id];
        if (!live || live.isValid === false) {
          const near = this.bot.entity.position.distanceTo(lastPos) <= 8;
          return { killed: near, at: lastPos };
        }
        lastPos = live.position.clone();
        const dist = this.bot.entity.position.distanceTo(live.position);
        if (dist > 24 || Date.now() > deadline) return { killed: false, at: lastPos };
        if (dist > 3.2) {
          if (chase) {
            this.bot.pathfinder.setGoal(new goals.GoalFollow(live, 1.5), true);
          } else if (dist > 6) {
            return { killed: false, at: lastPos };
          }
        } else if (Date.now() - lastAttack >= 620) {
          await this.bot.lookAt(live.position.offset(0, (live.height ?? 1.6) * 0.8, 0), true);
          this.bot.attack(live);
          lastAttack = Date.now();
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      if (chase) {
        try {
          const player = this.bot.players?.[this.authorizedPlayer]?.entity;
          if (this.continuousFollowActive && player) this.bot.pathfinder.setGoal(new goals.GoalFollow(player, 2), true);
          else this.bot.pathfinder.setGoal(null);
        } catch {
          // Ignore
        }
      }
    }
  }

  public async attackMobs(target: string, count: number, signal: AbortSignal): Promise<{ killed: number; pickedUp: number }> {
    if (PROTECTED_MOB_TYPES.has(target)) throw new Error(`I will not attack ${target}.`);
    this.continuousFollowActive = false;
    this.combatActive = true;
    try {
      await this.equipBestWeapon(signal, true);
      let killed = 0;
      let misses = 0;
      const ignore = new Set<number>();
      const killSpots: any[] = [];
      const before = this.inventorySnapshot();
      while (killed < count) {
        if (signal.aborted) throw new Error('Attack cancelled.');
        const ent = this.findNearestTarget(target, 32, ignore);
        if (!ent) {
          if (killed === 0) throw new Error(`No ${target === 'hostile' ? 'hostile mob' : target} within 32 blocks.`);
          break;
        }
        const result = await this.fightEntity(ent, signal, true, 30000);
        if (result.killed) {
          killed++;
          killSpots.push(result.at);
        } else {
          ignore.add(ent.id);
          if (++misses > 3) break;
        }
      }
      // Walk over the drops at each kill spot.
      for (const spot of killSpots) {
        if (signal.aborted) break;
        await new Promise((r) => setTimeout(r, 300));
        await this.collectItemEntities(spot, 6, signal, 8000);
      }
      return { killed, pickedUp: this.inventoryDelta(before, 'gain').total };
    } finally {
      this.combatActive = false;
    }
  }

  // Background self-defense: fight one threat without crafting; restores the previously held item.
  public async defendAgainst(entity: any, signal: AbortSignal, chase: boolean): Promise<boolean> {
    const heldBefore: string | null = this.bot.heldItem?.name ?? null;
    try {
      await this.equipBestWeapon(signal, false);
      const result = await this.fightEntity(entity, signal, chase, 20000);
      return result.killed;
    } finally {
      if (heldBefore && this.bot.heldItem?.name !== heldBefore) {
        const it = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === heldBefore);
        if (it) {
          try {
            await this.bot.equip(it, 'hand');
          } catch {
            // Ignore
          }
        }
      }
    }
  }

  // Walks to dropped item entities within the radius of the center; returns the inventory gain.
  private async collectItemEntities(
    center: any,
    radius: number,
    signal: AbortSignal,
    maxMs: number,
  ): Promise<{ total: number; summary: string }> {
    const before = this.inventorySnapshot();
    const tried = new Set<number>();
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new Error('Pickup cancelled.');
      const me = this.bot.entity.position;
      const drops = (Object.values(this.bot.entities ?? {}) as any[])
        .filter((e) => e?.name === 'item' && e.position && !tried.has(e.id) && e.position.distanceTo(center) <= radius)
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
      const drop = drops[0];
      if (!drop) break;
      tried.add(drop.id);
      try {
        await this.moveToPosition(
          { x: Math.floor(drop.position.x), y: Math.floor(drop.position.y), z: Math.floor(drop.position.z) },
          1,
          signal,
        );
      } catch (err) {
        if (signal.aborted) throw err;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return this.inventoryDelta(before, 'gain');
  }

  public async pickupNearbyItems(radius: number, signal: AbortSignal): Promise<{ total: number; summary: string }> {
    this.continuousFollowActive = false;
    return this.collectItemEntities(this.bot.entity.position.clone(), radius, signal, 30000);
  }

  public async sleepInBed(signal: AbortSignal): Promise<Position> {
    this.continuousFollowActive = false;
    const t: number = this.bot.time?.timeOfDay ?? 0;
    const night = t >= 12542 && t <= 23460;
    if (!night && !(this.bot.thunderState > 0)) {
      throw new Error('I can only sleep at night or during a thunderstorm.');
    }
    if (this.bot.isSleeping) return this.getBotState().position;
    const bedIds = (Object.values(this.bot.registry.blocksByName) as any[])
      .filter((b) => b.name.endsWith('_bed'))
      .map((b) => b.id);
    const findBed = () => this.bot.findBlock({ matching: bedIds, maxDistance: 32 });
    let bed = findBed();
    if (!bed) {
      const bedItem = () => ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name.endsWith('_bed'));
      if (!bedItem()) {
        try {
          await this.ensureItem('white_bed', 1, signal, 0);
        } catch (err) {
          if (signal.aborted) throw err;
          throw new Error(
            `No bed nearby and I could not craft one (needs 3 wool + 3 planks): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      const item = bedItem();
      if (!item) throw new Error('No bed in inventory.');
      await this.placeNearby(item.name, signal);
      await new Promise((r) => setTimeout(r, 300));
      bed = findBed();
      if (!bed) throw new Error('Could not place the bed.');
    }
    const bp = bed.position;
    if (this.bot.entity.position.distanceTo(bp.offset(0.5, 0.5, 0.5)) > 2.5) {
      await this.moveToPosition({ x: bp.x, y: bp.y, z: bp.z }, 2, signal);
    }
    if (signal.aborted) throw new Error('Sleep cancelled.');
    try {
      await this.bot.sleep(this.bot.blockAt(bp));
    } catch (err) {
      throw new Error(`Could not sleep: ${err instanceof Error ? err.message : String(err)}`);
    }
    const start = Date.now();
    while (!this.bot.isSleeping && Date.now() - start < 2500) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!this.bot.isSleeping) throw new Error('Sleeping could not be verified.');
    return { x: bp.x, y: bp.y, z: bp.z };
  }

  public async wakeUp(): Promise<void> {
    if (this.bot.isSleeping) {
      try {
        await this.bot.wake();
      } catch {
        // Ignore
      }
    }
  }

  private equippedName(slot: EquipSlot): string | null {
    if (slot === 'hand') return this.bot.heldItem?.name ?? null;
    try {
      const idx: number = this.bot.getEquipmentDestSlot(slot);
      return this.bot.inventory?.slots?.[idx]?.name ?? null;
    } catch {
      return null;
    }
  }

  public async unequipSlots(
    slot: 'all' | 'armor' | 'head' | 'torso' | 'legs' | 'feet' | 'hand' | 'off-hand',
    signal: AbortSignal,
  ): Promise<string[]> {
    const ARMOR: EquipSlot[] = ['head', 'torso', 'legs', 'feet'];
    const slots: EquipSlot[] =
      slot === 'all' ? [...ARMOR, 'hand', 'off-hand'] : slot === 'armor' ? ARMOR : [slot];
    const removed: string[] = [];
    for (const s of slots) {
      if (signal.aborted) throw new Error('Unequip cancelled.');
      const name = this.equippedName(s);
      if (!name) continue;
      if (this.bot.inventory.emptySlotCount() === 0) throw new Error(`Inventory full; could not take off ${name}.`);
      await this.bot.unequip(s);
      if (this.equippedName(s) === null) removed.push(name);
    }
    return removed;
  }

  public async equipAllArmor(signal: AbortSignal): Promise<string[]> {
    const TIERS = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite'];
    const SLOTS: Array<[EquipSlot, RegExp]> = [
      ['head', /_helmet$|^turtle_helmet$/],
      ['torso', /_chestplate$/],
      ['legs', /_leggings$/],
      ['feet', /_boots$/],
    ];
    const rank = (n: string) => TIERS.findIndex((t) => n.startsWith(t));
    const worn: string[] = [];
    for (const [slot, re] of SLOTS) {
      if (signal.aborted) throw new Error('Equip cancelled.');
      const best = ((this.bot.inventory?.items() ?? []) as any[])
        .filter((i) => re.test(i.name))
        .sort((a, b) => rank(b.name) - rank(a.name))[0];
      const current = this.equippedName(slot);
      if (!best || (current && rank(current) >= rank(best.name))) {
        if (current) worn.push(current);
        continue;
      }
      await this.bot.equip(best, slot);
      if (this.equippedName(slot) === best.name) worn.push(best.name);
    }
    return worn;
  }

  public async equipItem(itemName: string, slot: EquipSlot | null, signal: AbortSignal): Promise<EquipSlot> {
    const dest: EquipSlot = slot ?? 'hand';
    if (this.equippedName(dest) === itemName) return dest;
    const find = () => ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === itemName);
    if (!find()) {
      try {
        await this.ensureItem(itemName, 1, signal, 0);
      } catch (err) {
        if (signal.aborted) throw err;
        throw new Error(`No ${itemName} in inventory and I could not craft it.`);
      }
    }
    const item = find();
    if (!item) throw new Error(`No ${itemName} in inventory.`);
    if (signal.aborted) throw new Error('Equip cancelled.');
    await this.bot.equip(item, dest);
    await new Promise((r) => setTimeout(r, 200));
    if (this.equippedName(dest) !== itemName) throw new Error(`Equipping ${itemName} (${dest}) could not be verified.`);
    return dest;
  }

  public async giveItemToPlayer(
    itemName: string,
    count: number | null,
    signal: AbortSignal,
  ): Promise<{ total: number; summary: string }> {
    this.continuousFollowActive = false;
    const player = this.bot.players?.[this.authorizedPlayer]?.entity;
    if (!player?.position) throw new Error('I cannot see you.');
    const items = ((this.bot.inventory?.items() ?? []) as any[]).filter((i) => itemName === 'all' || i.name === itemName);
    if (items.length === 0) return { total: 0, summary: '' };
    if (this.bot.entity.position.distanceTo(player.position) > 2.5) {
      const p = player.position;
      await this.moveToPosition({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, 2, signal);
    }
    await this.bot.lookAt(player.position.offset(0, 1.2, 0), true);
    const before = this.inventorySnapshot();
    let remaining = count ?? Infinity;
    for (const it of items) {
      if (signal.aborted) throw new Error('Give cancelled.');
      if (remaining <= 0) break;
      const amount = Math.min(it.count, remaining);
      try {
        if (amount >= it.count) await this.bot.tossStack(it);
        else await this.bot.toss(it.type, it.metadata ?? null, amount);
        remaining -= amount;
      } catch (err) {
        console.log(`   [Give] toss ${it.name} x${amount} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await new Promise((r) => setTimeout(r, 300));
    return this.inventoryDelta(before, 'loss');
  }

  // Kind keywords -> block name patterns for "open the door", "close the gate", "press the button".
  private static readonly USE_KINDS: Record<string, RegExp> = {
    door: /_door$/,
    trapdoor: /_trapdoor$/,
    gate: /_fence_gate$/,
    fence_gate: /_fence_gate$/,
    lever: /^lever$/,
    button: /_button$/,
  };

  public async useTargetBlock(
    signal: AbortSignal,
    options: { block?: string | undefined; state?: 'open' | 'close' | 'toggle' | undefined; all?: boolean | undefined } = {},
  ): Promise<{ block: string; position: Position; change: string | null }> {
    this.continuousFollowActive = false;
    const looked = this.useTarget;
    this.useTarget = null;
    const kind = options.block?.replace(/s$/, '');
    const pattern = kind
      ? (LiveMineflayerWorldAdapter.USE_KINDS[kind] ?? new RegExp(`^${kind}$`))
      : null;

    // Named kind (or no looked-at block): find matching blocks around the bot.
    if (pattern && (!looked || !pattern.test(this.bot.blockAt(new Vec3(looked.x, looked.y, looked.z))?.name ?? ''))) {
      const bp = this.bot.entity.position;
      const found: any[] = (this.bot.findBlocks({
        matching: (b: any) => Boolean(b && pattern.test(b.name)),
        maxDistance: 10,
        count: 32,
      }) ?? [])
        // Doors are two blocks tall: keep only the lower half.
        .filter((v: any) => {
          const b = this.bot.blockAt(v);
          const props = b?.getProperties?.() ?? {};
          return !('half' in props) || props.half === 'lower' || props.half === 'bottom' || props.half === 'top' && !/_door$/.test(b.name);
        })
        .sort((a: any, b: any) => a.distanceTo(bp) - b.distanceTo(bp));
      if (found.length === 0) throw new Error(`No ${options.block} within 10 blocks.`);
      const targets = options.all ? found : found.slice(0, 1);
      const results: string[] = [];
      let skipped = 0;
      for (const v of targets) {
        if (signal.aborted) throw new Error('Use cancelled.');
        const b = this.bot.blockAt(v);
        const isOpen = String(b?.getProperties?.().open) === 'true';
        if ((options.state === 'close' && !isOpen) || (options.state === 'open' && isOpen)) {
          skipped++;
          continue;
        }
        const r = await this.useOneBlock({ x: v.x, y: v.y, z: v.z }, signal);
        if (r.change) results.push(r.change);
      }
      const first = this.bot.blockAt(targets[0]);
      if (results.length === 0 && skipped > 0) {
        return { block: `${targets.length} ${first?.name ?? options.block}`, position: { x: targets[0].x, y: targets[0].y, z: targets[0].z }, change: `already ${options.state === 'close' ? 'closed' : 'open'}` };
      }
      return {
        block: `${results.length} ${first?.name ?? options.block}`,
        position: { x: targets[0].x, y: targets[0].y, z: targets[0].z },
        change: results.length > 0 ? [...new Set(results)].join(', ') : null,
      };
    }

    if (!looked) throw new Error('I cannot see the block you are looking at; name the block (e.g. "close the door").');
    const lb = this.bot.blockAt(new Vec3(looked.x, looked.y, looked.z));
    const lookedOpen = String(lb?.getProperties?.().open) === 'true';
    if ((options.state === 'close' && !lookedOpen && lb && 'open' in (lb.getProperties?.() ?? {})) ||
        (options.state === 'open' && lookedOpen)) {
      return { block: lb!.name, position: looked, change: `already ${options.state === 'close' ? 'closed' : 'open'}` };
    }
    return this.useOneBlock(looked, signal);
  }

  private async useOneBlock(target: Position, signal: AbortSignal): Promise<{ block: string; position: Position; change: string | null }> {
    const vec = new Vec3(target.x, target.y, target.z);
    const first = this.bot.blockAt(vec);
    if (!first || /^(air|cave_air|void_air|water|lava)$/.test(first.name)) {
      throw new Error('There is no usable block there.');
    }
    if (this.bot.entity.position.offset(0, 1.62, 0).distanceTo(vec.offset(0.5, 0.5, 0.5)) > 4.2) {
      await this.moveToPosition(target, 2, signal);
    }
    if (signal.aborted) throw new Error('Use cancelled.');
    const KEYS = ['open', 'powered', 'note', 'delay', 'mode', 'inverted', 'lit'];
    const props = (b: any): Record<string, unknown> => {
      try {
        return (b?.getProperties?.() ?? {}) as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    const block = this.bot.blockAt(vec);
    const before = props(block);
    await this.bot.lookAt(vec.offset(0.5, 0.5, 0.5), true);
    await this.bot.activateBlock(block);
    await new Promise((r) => setTimeout(r, 400));
    const after = props(this.bot.blockAt(vec));
    // Containers/workstations open a window; close it again.
    try {
      if (this.bot.currentWindow) this.bot.closeWindow(this.bot.currentWindow);
    } catch {
      // Ignore
    }
    const present = KEYS.filter((k) => k in before);
    if (present.length === 0) return { block: block.name, position: target, change: null };
    const changed = present.find((k) => String(before[k]) !== String(after[k]));
    if (!changed) throw new Error(`${block.name} did not react (it may need redstone power).`);
    const change =
      changed === 'open'
        ? String(after[changed]) === 'true' ? 'opened' : 'closed'
        : `${changed} ${String(before[changed])} -> ${String(after[changed])}`;
    return { block: block.name, position: target, change };
  }

  private async plantSeedOn(farmland: any, seedName: string, cropBlock: string): Promise<boolean> {
    const seed = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === seedName);
    if (!seed) return false;
    await this.bot.equip(seed, 'hand');
    const fl = this.bot.blockAt(farmland);
    if (!fl || fl.name !== 'farmland') return false;
    try {
      await this.bot.placeBlock(fl, new Vec3(0, 1, 0));
    } catch {
      // Verified below; the block update may arrive late.
    }
    await new Promise((r) => setTimeout(r, 200));
    return this.bot.blockAt(farmland.offset(0, 1, 0))?.name === cropBlock;
  }

  public async farmCrops(
    mode: 'harvest' | 'plant',
    crop: FarmCrop,
    count: number,
    signal: AbortSignal,
  ): Promise<{ done: number; extra: number }> {
    this.continuousFollowActive = false;
    const info: Record<FarmCrop, { maxAge: number; seed: string }> = {
      wheat: { maxAge: 7, seed: 'wheat_seeds' },
      carrots: { maxAge: 7, seed: 'carrot' },
      potatoes: { maxAge: 7, seed: 'potato' },
      beetroots: { maxAge: 3, seed: 'beetroot_seeds' },
    };
    const { maxAge, seed } = info[crop];
    const cropId = this.bot.registry.blocksByName[crop].id;
    const keyOf = (v: any) => `${v.x},${v.y},${v.z}`;
    const isAir = (b: any) => Boolean(b) && /^(air|cave_air)$/.test(b.name);
    const tried = new Set<string>();
    const near = async (v: any) => {
      if (this.bot.entity.position.offset(0, 1.62, 0).distanceTo(v.offset(0.5, 0.5, 0.5)) > 4) {
        await this.moveToPosition({ x: v.x, y: v.y, z: v.z }, 3, signal);
      }
    };
    let done = 0;
    let extra = 0;

    if (mode === 'harvest') {
      while (done < count) {
        if (signal.aborted) throw new Error('Farming cancelled.');
        const me = this.bot.entity.position;
        const found: any[] = this.bot.findBlocks({ matching: cropId, maxDistance: 16, count: 256 }) ?? [];
        const mature = found
          .filter((v) => !tried.has(keyOf(v)) && Number(this.bot.blockAt(v)?.getProperties?.()?.age) === maxAge)
          .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
        const v = mature[0];
        if (!v) break;
        tried.add(keyOf(v));
        try {
          await near(v);
          const block = this.bot.blockAt(v);
          if (!block || block.name !== crop) continue;
          await this.bot.lookAt(v.offset(0.5, 0.5, 0.5), true);
          await this.bot.dig(block);
          if (this.bot.blockAt(v)?.name === crop) continue;
          done++;
          await new Promise((r) => setTimeout(r, 250));
          await this.collectItemEntities(v, 3, signal, 3000);
          if (await this.plantSeedOn(v.offset(0, -1, 0), seed, crop)) extra++;
        } catch (err) {
          if (signal.aborted) throw err;
        }
      }
      return { done, extra };
    }

    // Plant mode.
    if (this.rawCount(seed) < 1) throw new Error(`No ${seed} to plant.`);
    const target = Math.min(count, this.rawCount(seed));
    const hoeItem = () => ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name.endsWith('_hoe'));
    if (!hoeItem()) {
      try {
        await this.ensureItem('wooden_hoe', 1, signal, 0);
      } catch (err) {
        if (signal.aborted) throw err;
        console.log(`   [Farm] No hoe: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const farmlandId = this.bot.registry.blocksByName['farmland'].id;
    const waterId = this.bot.registry.blocksByName['water'].id;
    let guard = 0;
    while (done < target && guard++ < target * 4) {
      if (signal.aborted) throw new Error('Farming cancelled.');
      if (this.rawCount(seed) < 1) break;
      const me = this.bot.entity.position;
      const farmland: any[] = (this.bot.findBlocks({ matching: farmlandId, maxDistance: 16, count: 128 }) ?? []).filter(
        (v: any) => !tried.has(keyOf(v)) && isAir(this.bot.blockAt(v.offset(0, 1, 0))),
      );
      let candidates: any[] = farmland;
      if (candidates.length === 0 && hoeItem()) {
        const tillable = new Map<string, any>();
        const waters: any[] = this.bot.findBlocks({ matching: waterId, maxDistance: 16, count: 64 }) ?? [];
        for (const w of waters) {
          for (let dx = -4; dx <= 4; dx++) {
            for (let dz = -4; dz <= 4; dz++) {
              const v = w.offset(dx, 0, dz);
              const k = keyOf(v);
              if (tried.has(k) || tillable.has(k)) continue;
              const b = this.bot.blockAt(v);
              if (b && (b.name === 'dirt' || b.name === 'grass_block') && isAir(this.bot.blockAt(v.offset(0, 1, 0)))) {
                tillable.set(k, v);
              }
            }
          }
        }
        candidates = [...tillable.values()];
      }
      candidates.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
      const v = candidates[0];
      if (!v) break;
      tried.add(keyOf(v));
      try {
        await near(v);
        let block = this.bot.blockAt(v);
        if (block && block.name !== 'farmland') {
          const hoe = hoeItem();
          if (!hoe) continue;
          await this.bot.equip(hoe, 'hand');
          await this.bot.lookAt(v.offset(0.5, 1, 0.5), true);
          await this.bot.activateBlock(block, new Vec3(0, 1, 0));
          await new Promise((r) => setTimeout(r, 250));
          block = this.bot.blockAt(v);
          if (!block || block.name !== 'farmland') continue;
          extra++;
        }
        if (await this.plantSeedOn(v, seed, crop)) done++;
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }
    return { done, extra };
  }

  // Casts once and waits for a catch (with a time limit); reels in on abort/timeout.
  private castOnce(signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const reel = () => {
        try {
          this.bot.activateItem();
        } catch {
          // Ignore
        }
      };
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        finish();
        reel();
        reject(new Error('Fishing cancelled.'));
      };
      const timer = setTimeout(() => {
        finish();
        reel();
        reject(new Error('No bite.'));
      }, 60000);
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(this.bot.fish()).then(
        () => {
          finish();
          resolve();
        },
        (err: unknown) => {
          finish();
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }

  public async fishItems(count: number, signal: AbortSignal): Promise<{ caught: number; summary: string }> {
    this.continuousFollowActive = false;
    if (this.rawCount('fishing_rod') < 1) {
      try {
        await this.ensureItem('fishing_rod', 1, signal, 0);
      } catch (err) {
        if (signal.aborted) throw err;
        throw new Error(
          `No fishing rod and I could not craft one (needs 3 sticks + 2 string): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const waterId = this.bot.registry.blocksByName['water'].id;
    const me = this.bot.entity.position;
    const waters: any[] = (this.bot.findBlocks({ matching: waterId, maxDistance: 16, count: 64 }) ?? [])
      .filter((v: any) => /^(air|cave_air)$/.test(this.bot.blockAt(v.offset(0, 1, 0))?.name ?? ''))
      .sort((a: any, b: any) => a.distanceTo(me) - b.distanceTo(me));
    const water = waters[0];
    if (!water) throw new Error('No open water within 16 blocks.');
    if (Math.hypot(water.x - me.x, water.z - me.z) > 4) {
      await this.moveToPosition({ x: water.x, y: water.y, z: water.z }, 3, signal);
    }
    const rod = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === 'fishing_rod');
    if (!rod) throw new Error('No fishing rod in inventory.');
    await this.bot.equip(rod, 'hand');
    const before = this.inventorySnapshot();
    let caught = 0;
    let failures = 0;
    while (caught < count && failures <= 3) {
      if (signal.aborted) throw new Error('Fishing cancelled.');
      if (this.bot.heldItem?.name !== 'fishing_rod') {
        const r = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === 'fishing_rod');
        if (!r) break;
        await this.bot.equip(r, 'hand');
      }
      await this.bot.lookAt(water.offset(0.5, 1, 0.5), true);
      const itemsBefore = this.totalItemCount();
      try {
        await this.castOnce(signal);
      } catch (err) {
        if (signal.aborted) throw err;
        failures++;
        continue;
      }
      const start = Date.now();
      while (this.totalItemCount() <= itemsBefore && Date.now() - start < 2500) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (this.totalItemCount() > itemsBefore) caught++;
      else failures++;
    }
    const gain = this.inventoryDelta(before, 'gain');
    return { caught, summary: gain.summary || 'nothing' };
  }

  // Jumps and places the block under the bot (one pillar step).
  private async jumpPlaceUnder(blockName: string, signal: AbortSignal): Promise<boolean> {
    const item = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === blockName);
    if (!item) return false;
    await this.bot.equip(item, 'hand');
    const feet = this.bot.entity.position.floored();
    const head = this.bot.blockAt(feet.offset(0, 2, 0));
    if (head && head.boundingBox !== 'empty') return false;
    const below = this.bot.blockAt(feet.offset(0, -1, 0));
    if (!below || below.boundingBox !== 'block') return false;
    try {
      await this.bot.look(this.bot.entity.yaw, -Math.PI / 2, true);
      this.bot.setControlState('jump', true);
      const start = Date.now();
      while (Date.now() - start < 1000) {
        if (signal.aborted) return false;
        if (this.bot.entity.position.y >= feet.y + 1.05) {
          try {
            await this.bot.placeBlock(below, new Vec3(0, 1, 0));
          } catch {
            // Verified below.
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    } finally {
      this.bot.setControlState('jump', false);
    }
    await new Promise((r) => setTimeout(r, 300));
    return this.bot.blockAt(feet)?.name === blockName;
  }

  public async buildStructure(
    shape: BuildShape,
    blockName: string,
    dims: { width: number | null; height: number | null; length: number | null },
    signal: AbortSignal,
  ): Promise<{ placed: number; required: number }> {
    this.continuousFollowActive = false;
    const target = this.buildTarget;
    this.buildTarget = null;
    const solid = (b: any) => Boolean(b) && b.boundingBox === 'block';
    const free = (b: any) => !b || b.boundingBox === 'empty';
    const done = (v: any) => this.bot.blockAt(v)?.name === blockName;
    const feet = this.bot.entity.position.floored();

    // Facing axis: toward the looked-at spot, otherwise the bot's view direction.
    const axisOf = (dx: number, dz: number) =>
      Math.abs(dx) >= Math.abs(dz) ? new Vec3(Math.sign(dx) || 1, 0, 0) : new Vec3(0, 0, Math.sign(dz) || 1);
    const yaw: number = this.bot.entity.yaw ?? 0;
    let forward = axisOf(-Math.sin(yaw), -Math.cos(yaw));
    let base = feet.plus(forward.scaled(2));
    if (target && shape !== 'pillar' && shape !== 'bridge') {
      base = new Vec3(target.ref.x + target.face.x, target.ref.y + target.face.y, target.ref.z + target.face.z);
      const dx = base.x - feet.x;
      const dz = base.z - feet.z;
      if (dx !== 0 || dz !== 0) forward = axisOf(dx, dz);
    }
    const right = new Vec3(-forward.z, 0, forward.x);
    const ensureBlocks = async (needed: number) => {
      if (needed <= 0 || this.rawCount(blockName) >= needed) return;
      try {
        await this.ensureItem(blockName, needed, signal, 0);
      } catch (err) {
        if (signal.aborted) throw err;
        if (this.rawCount(blockName) === 0) {
          throw new Error(`Could not get ${blockName}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    if (shape === 'pillar') {
      const height = dims.height ?? 3;
      await ensureBlocks(height);
      const start = this.bot.entity.position.floored();
      for (let i = 0; i < height; i++) {
        if (signal.aborted) throw new Error('Build cancelled.');
        if (!(await this.jumpPlaceUnder(blockName, signal))) break;
      }
      let placed = 0;
      for (let i = 0; i < height; i++) if (done(start.offset(0, i, 0))) placed++;
      return { placed, required: height };
    }

    if (shape === 'bridge') {
      const length = dims.length ?? 5;
      const start = feet.clone();
      const cellAt = (i: number) => start.plus(forward.scaled(i)).offset(0, -1, 0);
      let needed = 0;
      for (let i = 1; i <= length; i++) if (!solid(this.bot.blockAt(cellAt(i)))) needed++;
      await ensureBlocks(needed);
      const faceYaw = Math.atan2(-forward.x, -forward.z);
      try {
        this.bot.setControlState('sneak', true);
        for (let guard = 0; guard < length * 3; guard++) {
          if (signal.aborted) throw new Error('Build cancelled.');
          const cur = this.bot.entity.position.floored();
          const step = (cur.x - start.x) * forward.x + (cur.z - start.z) * forward.z;
          if (step >= length) break;
          const next = cur.plus(forward);
          if (!solid(this.bot.blockAt(next.offset(0, -1, 0)))) {
            const item = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === blockName);
            if (!item) break;
            await this.bot.equip(item, 'hand');
            const ref = this.bot.blockAt(cur.offset(0, -1, 0));
            if (!solid(ref)) break;
            try {
              await this.bot.placeBlock(ref, forward);
            } catch {
              // Verified below.
            }
            await new Promise((r) => setTimeout(r, 150));
            if (!solid(this.bot.blockAt(next.offset(0, -1, 0)))) break;
          }
          // Walk onto the next block while sneaking.
          await this.bot.look(faceYaw, 0, true);
          this.bot.setControlState('forward', true);
          const t0 = Date.now();
          while (Date.now() - t0 < 1500 && !this.bot.entity.position.floored().equals(next)) {
            await new Promise((r) => setTimeout(r, 50));
          }
          this.bot.setControlState('forward', false);
          if (!this.bot.entity.position.floored().equals(next)) break;
        }
      } finally {
        this.bot.setControlState('forward', false);
        this.bot.setControlState('sneak', false);
      }
      let placed = 0;
      for (let i = 1; i <= length; i++) if (solid(this.bot.blockAt(cellAt(i)))) placed++;
      return { placed, required: length };
    }

    // wall / floor / shelter: compute the target cells.
    const cells: any[] = [];
    const seen = new Set<string>();
    const add = (v: any) => {
      const k = `${v.x},${v.y},${v.z}`;
      if (!seen.has(k)) {
        seen.add(k);
        cells.push(v);
      }
    };
    if (shape === 'wall') {
      const width = dims.width ?? 5;
      const height = dims.height ?? 3;
      for (let i = 0; i < width; i++) {
        for (let j = 0; j < height; j++) add(base.plus(right.scaled(i - Math.floor(width / 2))).offset(0, j, 0));
      }
    } else if (shape === 'floor') {
      const width = dims.width ?? 5;
      const length = dims.length ?? 5;
      for (let i = 0; i < width; i++) {
        for (let k = 0; k < length; k++) add(base.plus(right.scaled(i - Math.floor(width / 2))).plus(forward.scaled(k)));
      }
    } else {
      const width = Math.max(3, dims.width ?? 5);
      const length = Math.max(3, dims.length ?? 5);
      const height = Math.max(2, dims.height ?? 3);
      const mid = Math.floor(width / 2);
      for (let i = 0; i < width; i++) {
        for (let k = 0; k < length; k++) {
          const col = base.plus(right.scaled(i - mid)).plus(forward.scaled(k));
          const edge = i === 0 || i === width - 1 || k === 0 || k === length - 1;
          for (let j = 0; j < height; j++) {
            const doorway = k === 0 && i === mid && j < 2;
            if (edge && !doorway) add(col.offset(0, j, 0));
          }
          add(col.offset(0, height, 0));
        }
      }
    }
    const required = cells.length;
    await ensureBlocks(cells.filter((v) => free(this.bot.blockAt(v))).length);
    cells.sort((a, b) => a.y - b.y || a.distanceTo(feet) - b.distanceTo(feet));
    const FACES = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];
    // Do not let the pathfinder dig through the structure while building.
    const movements = this.bot.pathfinder?.movements;
    const prevCanDig = movements?.canDig;
    if (movements) movements.canDig = false;
    try {
      for (let pass = 0; pass < 3; pass++) {
        let progress = false;
        for (const v of cells) {
          if (signal.aborted) throw new Error('Build cancelled.');
          if (done(v) || !free(this.bot.blockAt(v))) continue;
          const nb = FACES.map((f) => ({ f, b: this.bot.blockAt(v.plus(f)) })).find((x) => solid(x.b));
          if (!nb) continue;
          const item = ((this.bot.inventory?.items() ?? []) as any[]).find((i) => i.name === blockName);
          if (!item) return { placed: cells.filter(done).length, required };
          const center = v.offset(0.5, 0.5, 0.5);
          if (this.bot.entity.position.offset(0, 1.62, 0).distanceTo(center) > 4.2) {
            try {
              await this.moveToPosition({ x: v.x, y: v.y, z: v.z }, 3, signal);
            } catch (err) {
              if (signal.aborted) throw err;
              continue;
            }
          }
          const bf = this.bot.entity.position.floored();
          if (bf.equals(v) || bf.offset(0, 1, 0).equals(v)) {
            try {
              const away = v.minus(forward.scaled(2));
              await this.moveToPosition({ x: away.x, y: away.y, z: away.z }, 1, signal);
            } catch (err) {
              if (signal.aborted) throw err;
            }
            const nf = this.bot.entity.position.floored();
            if (nf.equals(v) || nf.offset(0, 1, 0).equals(v)) continue;
          }
          if (this.bot.heldItem?.name !== blockName) await this.bot.equip(item, 'hand');
          try {
            await this.bot.placeBlock(nb.b, nb.f.scaled(-1));
          } catch {
            // Verified below.
          }
          if (done(v)) progress = true;
        }
        if (!progress) break;
      }
    } finally {
      if (movements && prevCanDig !== undefined) movements.canDig = prevCanDig;
    }
    return { placed: cells.filter(done).length, required };
  }

  public clearPathfinderGoal(): void {
    this.stopGaze();
    if (this.continuousFollowActive) {
      return;
    }
    try {
      this.bot.pathfinder?.setGoal(null);
    } catch {
      // Ignore
    }
  }

  public clearControlStates(): void {
    if (this.continuousFollowActive) {
      return;
    }
    try {
      this.bot.clearControlStates?.();
    } catch {
      // Ignore
    }
  }

  public stopDigging(): void {
    try {
      this.bot.stopDigging?.();
    } catch {
      // Ignore
    }
  }

  public async closeActiveContainer(): Promise<void> {
    if (this.activeContainer) {
      try {
        this.activeContainer.close?.();
      } catch {
        // Ignore
      } finally {
        this.activeContainer = null;
      }
    }
  }
}

function findMatchingEntity(
  message: string,
  entities: readonly Entity[],
  preferredId?: unknown,
  requireType?: Entity['type'],
): Entity | undefined {
  const filtered = requireType ? entities.filter((e) => e.type === requireType) : entities;
  if (filtered.length === 0) return undefined;

  // 1. Check if explicit coordinates in message match an entity's position
  const explicitCoords = parseExplicitCoordinates(message);
  if (explicitCoords) {
    const coordMatch = filtered.find(
      (e) =>
        e.position &&
        Math.abs(e.position.x - explicitCoords.x) <= 2 &&
        Math.abs(e.position.y - explicitCoords.y) <= 2 &&
        Math.abs(e.position.z - explicitCoords.z) <= 2,
    );
    if (coordMatch) return coordMatch;
  }

  // 2. Check exact entity ID
  if (typeof preferredId === 'string' && preferredId.startsWith('ent_')) {
    const exact = filtered.find((e) => e.entity_id === preferredId);
    if (exact) return exact;
  }

  // 3. Match by keywords in entity name
  const lowerMsg = message.toLowerCase();
  for (const ent of filtered) {
    const words = ent.name
      .toLowerCase()
      .replace(/[.,!?;:]/g, ' ')
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 2 &&
          ![
            'remember',
            'this',
            'here',
            'save',
            'goto',
          ].includes(w),
      );
    if (words.some((w) => lowerMsg.includes(w))) {
      return ent;
    }
  }

  // 4. Synonym groups ("your house" -> an entity named "... main base").
  const SYNONYMS: readonly (readonly string[])[] = [
    ['home', 'house', 'base', 'camp', 'shelter', 'hut'],
    ['chest', 'storage', 'stash', 'box'],
    ['farm', 'field', 'crops'],
    ['mine', 'cave', 'quarry'],
  ];
  for (const group of SYNONYMS) {
    if (!group.some((w) => new RegExp(`\\b${w}s?\\b`).test(lowerMsg))) continue;
    const hit = [...filtered]
      .reverse()
      .find((e) => group.some((w) => new RegExp(`\\b${w}s?\\b`).test(e.name.toLowerCase())));
    if (hit) return hit;
  }

  // No match: never guess a destination.
  return undefined;
}

// Live-runner-specific addendum; appended after config/agent/system-prompt.md.
const LIVE_RUNTIME_ADDENDUM = `## Live runtime addendum (overrides the reply language above: reply in concise English)
You are an embodied AI companion in Minecraft Java Edition assisting a single authorized player.
Your job is to execute allowed skills safely, record only verified observations or player-approved locations in your Graph Memory (M2), and never hallucinate coordinates or evidence IDs.

## Allowed Skills (action field)
1. "follow_player": Follow the player dynamically ("follow me", "come", "come here").
2. "go_to": Navigate to a verified entity in memory or explicit coordinates ("go to base", "go to -481 112 211"). Requires action_args: { "target_entity_id": "ent_..." }.
3. "collect_oak": Chop and collect nearby wood logs (oak, birch, spruce, etc.) ("collect 5 logs", "chop trees"). Requires action_args: { "count": 5 }.
4. "deposit": Deposit collected wood logs into an approved chest in memory ("deposit logs", "put wood in chest"). Requires action_args: { "chest_entity_id": "ent_..." }.
5. "craft": Craft any craftable item, gathering wood and a crafting table if needed ("make an axe", "craft 4 torches"). Requires action_args: { "item": "wooden_axe", "count": 1 }.
6. "smelt": Smelt/cook in a furnace, preparing input, fuel and furnace ("smelt 8 iron", "cook 3 beef"). Requires action_args: { "item": "iron_ingot", "count": 8 }.
7. "mine_block": Mine any block type, crafting the right tool if needed ("mine 5 stone", "dig iron ore"). Requires action_args: { "block": "stone", "count": 5 }.
8. "eat": Eat food from inventory ("eat", "eat bread", "are you hungry? eat something"). action_args: {} or { "item": "bread" }.
9. "place_block": Place a block/item where the player is looking (crafts it first if missing). ("place a chest here", "make a chest and place it where I'm looking"). action_args: { "block": "chest" }.
10. "chest_transfer": Put items into or take items from the chest the player is looking at, or the nearest chest. Any item, "all" allowed ("put all your items in the chest", "take 5 bread from the chest"). action_args: { "direction": "put", "item": "all" } or { "direction": "take", "item": "bread", "count": 5 }. Prefer this over "deposit" unless the player names a chest saved in memory.
11. "attack": Fight or hunt mobs. target is a mob type id or "hostile" (nearest hostile mob); optional count 1-16. Equips/crafts a sword, picks up the drops. Never attacks players, villagers, iron golems or pets. ("kill that zombie", "hunt 2 cows", "get some food" when there are animals nearby, "fight the monsters"). action_args: { "target": "cow", "count": 2 } or { "target": "hostile" }.
12. "sleep": Sleep in a nearby bed (crafts and places a bed if needed). Only works at night or during a thunderstorm ("go to sleep", "it's night, sleep"). action_args: {}.
13. "equip": Hold or wear an item; armor slots are detected automatically ("wear the iron helmet", "hold your sword", "put the shield in your off-hand"). action_args: { "item": "iron_helmet" } or { "item": "shield", "slot": "off-hand" }. slot is one of hand, off-hand, head, torso, legs, feet.
14. "give_item": Walk to the player and toss them items ("give me 5 bread", "give me everything", "hand me the axe"). action_args: { "item": "bread", "count": 5 } or { "item": "all" }.
15. "use_block": Use (right-click) a block: door, trapdoor, fence gate, lever, button, bell, note block. With action_args {} it uses the block the player is looking at ("open that door"). With { "block": "door"|"trapdoor"|"gate"|"lever"|"button"|<block id>, "state"?: "open"|"close"|"toggle", "all"?: true } it finds the nearest such block(s) around the bot itself ("close the doors" -> { "block": "door", "state": "close", "all": true }). In plan steps always name the block, because the player's gaze is not available there.
16. "farm": Harvest mature crops and replant, or till soil near water and plant ("harvest the wheat", "plant carrots"). action_args: { "mode": "harvest", "crop": "wheat" } or { "mode": "plant", "crop": "potatoes", "count": 8 }. crop is wheat, carrots, potatoes or beetroots.
17. "fish": Fish in nearby water (crafts a fishing rod if possible) ("go fishing", "catch 3 fish"). action_args: { "count": 3 } (1-16).
18. "build": Build a simple structure where the player is looking (or in front of the bot). shape is pillar (pillar up under itself), wall, floor, shelter (5x5x3 hollow box with a doorway and roof) or bridge (line forward). Gathers/crafts the blocks first. ("build a cobblestone wall 5 wide 3 high", "make a shelter", "bridge forward 6 blocks", "pillar up 4"). action_args: { "shape": "wall", "block": "cobblestone", "width": 5, "height": 3 }. width/height/length are optional, each 1-8.
19. "pickup_items": Walk over dropped items nearby ("pick up the items", "grab that loot"). action_args: {} or { "radius": 8 } (1-16).
20. "set_behavior": Turn an always-on behavior on/off: "self_defense" (fight hostile mobs that come close to the bot or the player) or "auto_eat" (eat when hungry). Both are ON by default. ("protect me" -> self_defense true, "don't fight" -> self_defense false, "stop eating automatically" -> auto_eat false). action_args: { "behavior": "self_defense", "enabled": true }.
21. "unequip": Take off armor or empty hands into the inventory ("take off your armor", "unequip", "remove your helmet", "put your sword away"). action_args: {} (all armor) or { "slot": "head" } (all|armor|head|torso|legs|feet|hand|off-hand). To drop/hand over worn armor: unequip first, then give_item in next_steps.
22. "forget_memory": Delete saved memory records on explicit request ("forget your house", "remove everything from memory"). action_args: { "target": "all" } or { "target": "ent_..." } using an ID from APPROVED GRAPH MEMORY ENTITIES.
23. "approach": Walk to something you can perceive now (listed in SURROUNDINGS) or the player: "go to the chest", "stand next to the furnace", "get in the house" (approach the door/bed), "come to the bed". action_args: { "target": "chest" } (kinds: door, bed, chest, crafting_table, furnace, workstation, crops, farmland, ore, water, lava, or an exact block id), { "target": "looked_at" } or { "target": "player" }. Use go_to only for places saved in memory.
24. "look_at": Turn the head toward the player or something ("look at me", "look at the chest"). action_args: {} or { "target": "player" | "looked_at" | <block kind/id> }. "keep looking at me" / "watch me" -> { "target": "player", "keep": true } (tracks the player until the next action or stop).
25. "find": Search for something not currently in view and walk to it, exploring outward if needed: "find us a cave", "find a village", "look for water", "find iron ore", "find a cow". action_args: { "target": "cave" | "village" | "water" | "lava" | "tree" | "ore" | <block id> | <mob type>, "radius"?: 16-256 (default 128) }. It does NOT save anything; after finding, the player may say "remember this is the cave". Typos are common: "found us a cave" usually means "find us a cave".
26. "stop": Immediately stop all movement and tasks ("stop", "wait").
27. "none": Answer questions or chat without starting a physical action.

## Intent rules
- Understand the whole sentence, including negation ("don't take those logs" -> "none"), references to the recent conversation and to the bot inventory.
- Use the inventory you are given; do not gather materials the bot already has. Crafting gathers only what is missing.
- "that/this block", "what I'm looking at" refers to "Block the player is looking at"; use its name as the mine_block block.
- Use exact Minecraft item/block ids (snake_case) in action_args.
- "make X and place it" / "place X where I'm looking" -> place_block with block X (it crafts X if needed). A bare "place" refers to the item just crafted in the recent conversation.
- "lead me / take me / guide me / show me the way to X" means go_to X (you walk there, the player follows). Only "follow me / come" means follow_player.
- "your house", "our base", "home" refer to the saved place entity of that kind; pick its target_entity_id from the approved entities.
- Questions and complaints are never memory candidates; only answer them.
- Use the bot status (health, food, time, weather, held item, armor, nearby entities) to act naturally:
  - "I'm hungry" / "get food": if the bot has food, give_item it; otherwise attack a nearby food animal (cow, pig, sheep, chicken), then later smelt the raw meat (e.g. cooked_beef) or eat. If crops are mature nearby, farm harvest is also fine.
  - "protect me" / "guard me" -> set_behavior self_defense true. A hostile mob right next to the player -> attack "hostile".
  - "it's night" / "let's sleep" / "skip the night" -> sleep (only at night or in a thunderstorm; otherwise say it is daytime).
  - "open/close the door", "flip the lever", "press the button" -> use_block (the block the player is looking at).
  - "put on armor" -> equip each armor piece in inventory (one per turn; pick the best one).
  - Never attack players, villagers, iron golems or pets, even if asked; reply that you will not.

## Output Schema
Respond ONLY with a single valid JSON object:
{
  "reply": "Short, helpful English reply for in-game chat (max 1-2 sentences)",
  "evidence_ids": [],
  "action": "none",
  "action_args": {},
  "memory_decision": {
    "candidate_id": null,
    "decision": "none",
    "requires_confirmation": false,
    "reason": "Short reason"
  },
  "next_steps": []
}

## Perception rule
Use SURROUNDINGS, nearby entities, inventory and the looked-at block to resolve what the player refers to ("the chest", "that door", "the bed over there", "inside the house"). Answer questions about the surroundings from that data only; if something is not listed, say you cannot see it.

## Honesty rule
Never claim in "reply" that you did or are doing a physical action (looking, moving, opening, eating...) unless "action" (or next_steps) actually performs it.
Never say you saved, noted, remembered, updated or forgot something in memory. Saving is decided by the application (it asks the player and confirms itself); forgetting only happens through forget_memory. If the player describes a place and no save question appears, answer briefly and suggest saying "remember this is <name>". Saving a new place of the same kind (e.g. a new house) automatically replaces the old record.
If no skill matches the request, use "action": "none" and say plainly you cannot do that yet. Never substitute a different skill
that does something else (e.g. never use "equip" to take items off, never use an item named "air").
"give_item" with item "all" throws the inventory to the player; worn armor is not in the inventory until "unequip".

## Multi-step requests
When the player asks for several things or something that needs several skills ("take the armor from the chest and wear it",
"make a chest and put all logs in it", "kill a cow, cook the beef and eat it"), put the FIRST step in "action"/"action_args"
and the remaining steps, in order, in "next_steps" as [{ "action": "...", "action_args": { ... } }] (max 5).
Each step runs only after the previous one succeeds. Use "next_steps": [] for single-step requests.
"equip" accepts "item": "armor" to wear the best armor in every slot at once; "chest_transfer" accepts "item": "armor".`;

async function main() {
  console.log(`=== LIVE MINECRAFT COMPANION (MODE: ${BOT_MODE.toUpperCase()} | MEMORY: M0/M1/M2) ===`);

  const { app: loadedApp, agent } = await loadConfiguration();
  // The system prompt is read from config/agent/system-prompt.md on disk;
  // the live-runner addendum and schema-aligned skill guide are appended.
  const liveSystemPrompt = [agent.systemPrompt, LIVE_RUNTIME_ADDENDUM, buildSkillArgumentGuide()].join('\n\n');
  // The local default player name is merged into AppConfig; the orchestrator and chat
  // listener verify authorization from the same source (single source of truth).
  const authorizedPlayer = loadedApp.minecraft.player_username ?? 'HyperionMert';
  const app: AppConfig = {
    ...loadedApp,
    minecraft: { ...loadedApp.minecraft, player_username: authorizedPlayer },
  };
  const dataDir = join(projectRoot, 'data/memory');

  const googleApiKey =
    process.env['GOOGLE_API_KEY']?.trim() ||
    process.env['ONLINE_LLM_API_KEY']?.trim() ||
    app.google_ai.api_key;
  const googleBaseUrl =
    process.env['GOOGLE_BASE_URL']?.trim() ||
    process.env['ONLINE_LLM_BASE_URL']?.trim() ||
    app.google_ai.base_url;
  const googleChatModel =
    process.env['GOOGLE_CHAT_MODEL']?.trim() ||
    process.env['ONLINE_LLM_MODEL']?.trim() ||
    app.google_ai.chat_model ||
    'gemini-3.5-flash-lite';
  const googleEmbeddingModel =
    process.env['GOOGLE_EMBEDDING_MODEL']?.trim() ||
    app.google_ai.embedding_model ||
    'gemini-embedding-2';

  const memoryStore = new MemoryStoreManager(dataDir);
  const initialSnapshot = await memoryStore.loadSnapshot();

  // Load F1 policy read-only if requested and trained; otherwise fall back to F0.
  let effectivePolicyMode: 'F0' | 'F1' = REQUESTED_POLICY_MODE;
  let policyInference: PolicyInference | undefined;
  if (effectivePolicyMode === 'F1') {
    try {
      const policyStorage = new PolicyStorageManager(join(dataDir, 'policy.json'));
      const inf = new PolicyInference(policyStorage);
      const state = await inf.load();
      if (state.trained) {
        policyInference = inf;
      } else {
        effectivePolicyMode = 'F0';
      }
    } catch {
      effectivePolicyMode = 'F0';
    }
  }

  console.log(`Target Minecraft : ${app.minecraft.host}:${app.minecraft.port}`);
  console.log(`Bot / Player     : ${app.minecraft.bot_username} / ${authorizedPlayer}`);
  console.log(`Runtime Mode     : ${BOT_MODE} (${BOT_MODE === 'experiment' ? '5 core skills, strict LoS' : '26 survival skills'})`);
  console.log(`Memory / Policy  : ${app.memory_mode} | ${effectivePolicyMode}`);
  console.log(`Google Gemini API: ${googleChatModel} (${googleBaseUrl})`);
  console.log(`Google Embedding : ${googleEmbeddingModel} | API Key: ${googleApiKey ? 'configured ✓' : 'MISSING ✗'}`);

  const googleClient = createGoogleAiClient({
    ...app,
    google_ai: {
      ...app.google_ai,
      api_key: googleApiKey,
      base_url: googleBaseUrl,
      chat_model: googleChatModel,
      embedding_model: googleEmbeddingModel,
    },
  });

  const initialEmbeddings = await memoryStore.loadEmbeddingsCache();
  let cacheDirty = false;
  for (const ent of initialSnapshot.entities) {
    if (initialEmbeddings.has(ent.entity_id)) continue;
    try {
      const emb = await googleClient.embed(`${ent.type} ${ent.name}`);
      initialEmbeddings.set(ent.entity_id, emb);
      cacheDirty = true;
    } catch {
      // Skip failing entity embedding; avoid dimension-mismatched placeholder vectors.
    }
  }
  if (cacheDirty) {
    await memoryStore.saveEmbeddingsCache(initialEmbeddings).catch(() => undefined);
  }

  console.log(
    `✓ Loaded Memory: ${initialSnapshot.entities.length} verified entities, ${initialSnapshot.relations.length} graph relations (${initialEmbeddings.size} embeddings cached).`,
  );

  const bot = createBotConnection(app);
  bot.loadPlugin(pathfinder);
  // Automatically wears better armor picked up from the ground.
  bot.loadPlugin(armorManager);

  const worldAdapter = new LiveMineflayerWorldAdapter(
    bot,
    authorizedPlayer,
    app.observation.max_distance_blocks,
  );
  if (BOT_MODE === 'experiment') {
    worldAdapter.setBackgroundBehavior('self_defense', false);
    worldAdapter.setBackgroundBehavior('auto_eat', false);
  }
  // Use 128-block follow radius tolerance so FollowPlayerSkill never aborts while walking to the player
  const skillExecutor = new CompanionSkillExecutor(worldAdapter, {
    follow_player: new FollowPlayerSkill(worldAdapter, 128),
    go_to: new GoToSkill(worldAdapter, 3),
    forget_memory: new ForgetMemorySkill(async (target) => (orchestratorRef ? orchestratorRef.forgetEntities(target) : [])),
  });

  let orchestratorRef: CompanionOrchestrator | null = null;
  let replySentBeforeSkill = false;
  let currentTurnCounter = 0;

  // Multi-step plans: Gemini may return "next_steps"; they run one by one after each step succeeds.
  type PlanStep = { action: string; action_args: Record<string, unknown> };
  let pendingPlan: PlanStep[] = [];
  let forcedResponse: AgentResponse | null = null;

  let lastQueryEmbedding: Float32Array = new Float32Array(0);
  let cumulativeBanditReward = 0;

  const modelAdapter: OrchestratorModelAdapter = {
    embedText: async (text: string) => {
      try {
        const vec = await googleClient.embed(text);
        lastQueryEmbedding = vec;
        return vec;
      } catch (err) {
        console.warn('! Embedding error:', err instanceof Error ? err.message : String(err));
        lastQueryEmbedding = new Float32Array(0);
        return lastQueryEmbedding;
      }
    },
    generateResponse: async ({
      memoryMode,
      playerMessage,
      recentConversationPrompt,
      memoryRetrievalPrompt,
      retrievedEvidenceIds,
      candidate,
      suggestedPolicyAction,
    }): Promise<AgentResponse> => {
      const approvedEntities = orchestratorRef?.getApprovedEntities() ?? [];
      const approvedRelations = orchestratorRef?.getApprovedRelations() ?? [];
      const botState = worldAdapter.getBotState();
      const playerState = worldAdapter.getAuthorizedPlayerState();
      const visibleLogs = worldAdapter.findVisibleOakLogs();
      const invLogCount = worldAdapter.getInventoryItemCount('oak_log');
      const explicitCoords = parseExplicitCoordinates(playerMessage);
      const lowerMsg = playerMessage.toLowerCase().trim();

      // A queued plan step is executed as-is (it still passes the orchestrator guards and skill checks).
      if (forcedResponse) {
        const step = forcedResponse;
        forcedResponse = null;
        return step;
      }
      // Any real player message replaces the previous plan.
      pendingPlan = [];

      // 1. Fast-path for follow commands ("follow", "follow me", "come", "come here")
      if (
        /^(follow|follow me|come|come here|come to me)$/i.test(lowerMsg)
      ) {
        const reply = playerState
          ? `Following you! Your position is (${playerState.position.x}, ${playerState.position.y}, ${playerState.position.z}).`
          : 'I cannot see you in range right now, please come closer!';
        if (playerState) {
          sendInGameChat(bot, reply);
          replySentBeforeSkill = true;
        }
        return {
          reply,
          evidence_ids: [],
          action: playerState ? 'follow_player' : 'none',
          action_args: {},
          memory_decision: {
            candidate_id: null,
            decision: 'none',
            requires_confirmation: false,
            reason: 'Direct follow command.',
          },
        };
      }

      // 1b. Fast-path for skills / help / position / graph memory status queries
      if (/\b(skills|abilities|what can you do|commands|help)\b/i.test(lowerMsg)) {
        const skillSummary =
          BOT_MODE === 'experiment'
            ? '5 experiment skills (follow_player, go_to, collect_oak, deposit, stop)'
            : '26 skills (follow_player, go_to, collect_oak, craft, smelt, mine_block, eat, place_block, chest_transfer, attack, sleep, equip, unequip, give_item, use_block, farm, fish, build, pickup_items, set_behavior, forget_memory, approach, look_at, find, deposit, stop)';
        const memSummary =
          memoryMode === 'M0'
            ? 'M0 mode (persistent memory disabled)'
            : `${memoryMode} Graph Memory (${approvedEntities.length} locations, ${approvedRelations.length} relations saved)`;
        return {
          reply: `Mode: ${BOT_MODE} | Policy: ${effectivePolicyMode} | I have ${skillSummary} and ${memSummary}.`,
          evidence_ids: [...retrievedEvidenceIds],
          action: 'none',
          action_args: {},
          memory_decision: {
            candidate_id: null,
            decision: 'none',
            requires_confirmation: false,
            reason: 'Capabilities query.',
          },
        };
      }

      if (/\b(graph memory|saved locations|what locations|in your memory)\b/i.test(lowerMsg)) {
        if (memoryMode === 'M0') {
          return {
            reply: 'M0 mode: persistent memory is disabled; I only see the current state and last 6 messages.',
            evidence_ids: [],
            action: 'none',
            action_args: {},
            memory_decision: {
              candidate_id: null,
              decision: 'none',
              requires_confirmation: false,
              reason: 'M0 mode persistent memory disabled.',
            },
          };
        }
        const listStr =
          approvedEntities.length > 0
            ? approvedEntities
                .map(
                  (e) =>
                    `${e.name} [${e.type}] at (${e.position?.x ?? '?'}, ${e.position?.y ?? '?'}, ${e.position?.z ?? '?'})`,
                )
                .join(' | ')
            : 'none yet';
        return {
          reply: `Graph Memory (${approvedEntities.length} nodes, ${approvedRelations.length} edges): ${listStr}`,
          evidence_ids: [...retrievedEvidenceIds],
          action: 'none',
          action_args: {},
          memory_decision: {
            candidate_id: null,
            decision: 'none',
            requires_confirmation: false,
            reason: 'Graph memory query.',
          },
        };
      }

      // 2. If candidate requires confirmation (and is not an action command with explicit coords)
      if (candidate && suggestedPolicyAction === 'ask_confirmation') {
        const posStr = candidate.position
          ? `at (${candidate.position.x}, ${candidate.position.y}, ${candidate.position.z})`
          : '';
        return {
          reply: `Should I save "${candidate.proposed_entity?.name ?? candidate.summary}" ${posStr} to my Graph Memory? (yes / no)`,
          evidence_ids: [],
          action: 'none',
          action_args: {},
          memory_decision: {
            candidate_id: candidate.candidate_id,
            decision: 'ask_confirmation',
            requires_confirmation: true,
            reason: 'Awaiting player confirmation for new memory candidate.',
          },
        };
      }

      // 3. Check if this is an explicit memory save ("remember this...", without collect/go action)
      // Mine request for the block the player is looking at (raycast) or a named block.
      let mineRequest: { block: string; count: number } | null = null;
      let lookFailReply: string | null = null;
      if (isLookedAtMineRequest(playerMessage)) {
        const looked = worldAdapter.getLookedAtBlock();
        if (looked && looked.name !== 'air') {
          const n = playerMessage.match(/\b(\d{1,2})\b/);
          mineRequest = { block: looked.name, count: n ? Math.min(parseInt(n[1]!, 10), 32) : 1 };
          worldAdapter.setTargetCollectionAnchor(looked.position);
        } else {
          lookFailReply = 'I cannot see what you are looking at. Come closer or name the block.';
        }
      } else {
        mineRequest = resolveMineRequest(playerMessage, (b) => worldAdapter.isKnownBlock(b));
      }
      const isMineIntent = mineRequest !== null || lookFailReply !== null;
      const smeltRequest = isMineIntent ? null : resolveSmeltRequest(playerMessage);
      const craftRequest = smeltRequest || isMineIntent ? null : resolveCraftRequest(
        playerMessage,
        (n) => worldAdapter.isKnownItem(n),
        (n) => worldAdapter.getInventoryItemCount(n),
      );
      const isSmeltIntent = smeltRequest !== null;
      const isCraftIntent = craftRequest !== null || isSmeltIntent || isMineIntent;
      // Negated requests ("don't take those logs") never start an action.
      const isNegated = /\b(don'?t|do not|dont|never|no need|stop taking|stop breaking)\b/i.test(lowerMsg);
      const isCollectIntent =
        !isNegated &&
        !isCraftIntent &&
        (/\b(collect|chop|mine|gather|cut|get|take|harvest|break|clear|dig|digging)\b/i.test(
          lowerMsg,
        ) &&
          (/\b(oak|birch|spruce|wood|log|logs|tree|trees)\b/i.test(
            lowerMsg,
          ) ||
            explicitCoords !== null)) ||
        /\b(place block|under you|under yourself|take those|cut those|chop those|fell this|fell tree|mine this)\b/i.test(
          lowerMsg,
        );
      const isDepositIntent =
        !isCraftIntent &&
        /\b(deposit|put|store|place)\b/i.test(lowerMsg) &&
        /\b(chest|storage|box)\b/i.test(lowerMsg);
      const isNavIntent =
        !isCraftIntent &&
        /\b(go|goto|go\s+to|walk|move|navigate|head|return)\b/i.test(lowerMsg) &&
        !isCollectIntent &&
        !isDepositIntent;

      if (
        candidate &&
        suggestedPolicyAction === 'direct_approve' &&
        !isCollectIntent &&
        !isDepositIntent &&
        !isNavIntent &&
        !isCraftIntent
      ) {
        const latestEntity = approvedEntities[approvedEntities.length - 1];
        const posStr = candidate.position
          ? `(${candidate.position.x}, ${candidate.position.y}, ${candidate.position.z})`
          : '';
        const relCount = approvedRelations.filter(
          (r) =>
            latestEntity &&
            (r.from_entity_id === latestEntity.entity_id ||
              r.to_entity_id === latestEntity.entity_id),
        ).length;
        const relInfo = relCount > 0 ? ` and linked it to ${relCount} nearby graph node(s)` : '';
        return {
          reply: `Saved "${candidate.summary}" at ${posStr} to my Graph Memory${relInfo}!`,
          evidence_ids: [...retrievedEvidenceIds],
          action: 'none',
          action_args: {},
          memory_decision: {
            candidate_id: candidate.candidate_id,
            decision: 'direct_approve',
            requires_confirmation: false,
            reason: 'Direct approval by player.',
          },
        };
      }

      // 4. Build context strictly obeying M0 / M1 / M2 isolation and LoS rules
      const playerPosStr = playerState
        ? `(${playerState.position.x}, ${playerState.position.y}, ${playerState.position.z})`
        : 'not visible';

      const inventoryCounts = new Map<string, number>();
      for (const it of (bot.inventory?.items() ?? []) as any[]) {
        inventoryCounts.set(it.name, (inventoryCounts.get(it.name) ?? 0) + (it.count ?? 0));
      }
      const inventorySummary =
        inventoryCounts.size > 0 ? [...inventoryCounts].map(([n, c]) => `${n} x${c}`).join(', ') : 'empty';
      const lookedAt = worldAdapter.getLookedAtBlock();
      const lookedAtSummary = lookedAt
        ? `${lookedAt.name} at (${lookedAt.position.x}, ${lookedAt.position.y}, ${lookedAt.position.z})`
        : 'unknown (player not visible)';

      const survival = worldAdapter.getSurvivalSummary();
      const userContextPrompt = `
=== CURRENT WORLD & BOT STATE ===
- Bot Position: (${botState.position.x}, ${botState.position.y}, ${botState.position.z}) in ${botState.dimension}
- Player (${authorizedPlayer}) Position: ${playerPosStr}
- Runtime Mode: ${BOT_MODE} | Active Memory Mode: ${memoryMode} | Policy: ${effectivePolicyMode}
- Nearby Visible Wood Logs (LoS filtered): ${visibleLogs.length} visible
- Bot Inventory Wood Logs: ${invLogCount}
- Bot Full Inventory: ${inventorySummary}
- Block the player is looking at: ${lookedAtSummary}

=== SURROUNDINGS (LoS-visible notable blocks within 12, nearest first; wall-occluded blocks excluded) ===
${worldAdapter.describeSurroundings()}
- Bot Health: ${survival.health} | Food: ${survival.food}
- Time: ${survival.time} | Raining: ${survival.raining}
- Held Item: ${survival.held}
- Worn Armor: ${survival.armor}
- Nearby Entities (16 blocks): ${survival.entities}
- Background behaviors: self_defense ${worldAdapter.isBehaviorEnabled('self_defense') ? 'ON' : 'OFF'}, auto_eat ${worldAdapter.isBehaviorEnabled('auto_eat') ? 'ON' : 'OFF'}

=== RETRIEVED MEMORY CONTEXT (${memoryMode}) ===
${memoryRetrievalPrompt}
Allowed evidence_ids: ${JSON.stringify(retrievedEvidenceIds)}

=== RECENT CONVERSATION ===
${recentConversationPrompt}

=== PLAYER MESSAGE ===
${authorizedPlayer}: "${playerMessage}"

Produce a single JSON object matching the schema. Keep "reply" in concise English (1-2 sentences).`.trim();

      let parsedModelJson: Record<string, any> | null = null;
      // Track LLM latency and raw output for the dashboard.
      const llmStartedAt = Date.now();
      let llmRawOutput = '';
      let llmError: string | undefined;

      try {
        let rawContent = '';
        if (googleApiKey) {
          // Google Gemini API (native JSON mode)
          // The API key is sent in the x-goog-api-key header instead of the URL (prevents log leaks).
          const endpoint = `${googleBaseUrl}/models/${googleChatModel}:generateContent`;
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': googleApiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: liveSystemPrompt }] },
              contents: [{ parts: [{ text: userContextPrompt }] }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.2,
                maxOutputTokens: 512,
              },
            }),
            signal: AbortSignal.timeout(app.google_ai.request_timeout_ms),
          });

          if (response.ok) {
            const data: any = await response.json();
            rawContent = String(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '');
          } else {
            const errText = await response.text();
            llmError = `HTTP ${response.status}: ${errText.slice(0, 300)}`;
            console.warn('! Google Gemini API error:', response.status, errText);
          }
        } else {
          console.warn('! Google API Key is not set in .env (GOOGLE_API_KEY).');
        }

        if (rawContent) {
          const cleaned = stripThinkingAndFences(rawContent);
          try {
            parsedModelJson = JSON.parse(cleaned);
          } catch {
            const replyMatch = cleaned.match(/"reply"\s*:\s*"([^"]+)"/);
            if (replyMatch?.[1]) {
              parsedModelJson = { reply: replyMatch[1] };
            }
          }
        }
        llmRawOutput = rawContent;
      } catch (err) {
        llmError = err instanceof Error ? err.message : String(err);
        console.warn('! LLM request warning, applying safe normalization:', err);
      }

      let reply =
        typeof parsedModelJson?.reply === 'string' && parsedModelJson.reply.trim()
          ? parsedModelJson.reply.trim()
          : 'I am ready. Commands: "follow me", "stop", "collect 5 logs", "go to X Y Z", "remember this is home", "deposit logs".';

      if (DASHBOARD_ENABLED) {
        dashboard.addLog({
          playerMessage,
          systemPrompt: liveSystemPrompt,
          chatHistory: [{ role: 'user', content: userContextPrompt }],
          rawOutput: llmRawOutput,
          cleanReply: reply,
          latencyMs: Date.now() - llmStartedAt,
          model: googleChatModel,
          status: llmError || !llmRawOutput ? 'error' : 'success',
          ...(llmError ? { errorDetails: llmError } : {}),
        });
      }

      const allowedEvSet = new Set<string>(retrievedEvidenceIds);
      const rawEvIds: unknown[] = Array.isArray(parsedModelJson?.evidence_ids)
        ? parsedModelJson.evidence_ids
        : [];
      const validEvidenceIds = rawEvIds.filter(
        (id): id is EventId => typeof id === 'string' && allowedEvSet.has(id),
      );

      let action: AgentResponse['action'] =
        parsedModelJson?.action &&
        ['none', 'follow_player', 'go_to', 'collect_oak', 'deposit', 'craft', 'smelt', 'mine_block', 'eat', 'place_block', 'chest_transfer', 'attack', 'sleep', 'equip', 'give_item', 'use_block', 'farm', 'fish', 'build', 'pickup_items', 'set_behavior', 'unequip', 'forget_memory', 'approach', 'look_at', 'find', 'stop'].includes(
          parsedModelJson.action,
        )
          ? parsedModelJson.action
          : 'none';
      let actionArgs: Record<string, unknown> =
        parsedModelJson?.action_args && typeof parsedModelJson.action_args === 'object'
          ? { ...parsedModelJson.action_args }
          : {};

      // Gemini decides the action. Keyword rules are only a fallback when the model fails.
      const modelDecided =
        !llmError &&
        parsedModelJson !== null &&
        typeof parsedModelJson.action === 'string' &&
        parsedModelJson.action === action;
      if (modelDecided) {
        console.log(`   [Intent] Gemini chose: ${action} ${JSON.stringify(actionArgs)}`);
        const rawSteps: unknown[] = Array.isArray(parsedModelJson?.next_steps) ? parsedModelJson!.next_steps : [];
        pendingPlan = rawSteps
          .filter(
            (st): st is PlanStep =>
              typeof st === 'object' && st !== null && typeof (st as any).action === 'string' &&
              typeof ((st as any).action_args ?? {}) === 'object',
          )
          .map((st) => ({ action: st.action, action_args: { ...(st.action_args ?? {}) } }))
          .slice(0, 5);
        if (pendingPlan.length > 0) {
          console.log(`   [Plan] ${pendingPlan.length} more step(s): ${pendingPlan.map((st) => st.action).join(' -> ')}`);
        }
        // Bind "the block I'm looking at" to the raycast target when the model mines that block type.
        if (action === 'mine_block' && lookedAt && actionArgs['block'] === lookedAt.name) {
          worldAdapter.setTargetCollectionAnchor(lookedAt.position);
        } else if (action !== 'collect_oak') {
          worldAdapter.setTargetCollectionAnchor(null);
        }
        worldAdapter.setChestTarget(
          action === 'chest_transfer' && lookedAt && /chest|barrel/.test(lookedAt.name) ? lookedAt.position : null,
        );
        worldAdapter.setPlaceTarget(
          action === 'place_block' && lookedAt && lookedAt.face ? { ref: lookedAt.position, face: lookedAt.face } : null,
        );
        worldAdapter.setUseTarget(action === 'use_block' && lookedAt ? lookedAt.position : null);
        worldAdapter.setBuildTarget(
          action === 'build' && lookedAt && lookedAt.face ? { ref: lookedAt.position, face: lookedAt.face } : null,
        );
      } else if (lookFailReply) {
        action = 'none';
        actionArgs = {};
        reply = lookFailReply;
      } else if (mineRequest) {
        action = 'mine_block';
        actionArgs = { block: mineRequest.block, count: mineRequest.count };
        reply = `Mining ${mineRequest.count} ${mineRequest.block}!`;
      } else if (isSmeltIntent && smeltRequest) {
        action = 'smelt';
        actionArgs = { item: smeltRequest.item, count: smeltRequest.count };
        reply = `Smelting ${smeltRequest.count} ${smeltRequest.item}!`;
      } else if (isCraftIntent && craftRequest) {
        action = 'craft';
        actionArgs = { item: craftRequest.item, count: craftRequest.count };
        reply = `Crafting ${craftRequest.count} ${craftRequest.item}!`;
      } else if (isCollectIntent) {
        action = 'collect_oak';
        // Remove explicit X Y Z coordinates before looking for a log count number
        const msgWithoutCoords = explicitCoords
          ? lowerMsg.replace(/-?\d+\s*[,\s]\s*-?\d+\s*[,\s]\s*-?\d+/, ' ')
          : lowerMsg;
        const numMatch = msgWithoutCoords.match(/\b(\d{1,2})\b/);
        const requestedCount = numMatch
          ? Math.min(Math.max(parseInt(numMatch[1]!, 10), 1), 16)
          : /\b(all|those|tree|whole)\b/i.test(lowerMsg)
            ? 16
            : 8;
        actionArgs = { count: requestedCount };

        if (explicitCoords) {
          worldAdapter.setTargetCollectionAnchor(explicitCoords);
          reply = `Heading to (${explicitCoords.x}, ${explicitCoords.y}, ${explicitCoords.z}) to collect ${requestedCount} wood log(s)!`;
        } else {
          worldAdapter.setTargetCollectionAnchor(null);
          reply = `Collecting ${requestedCount} wood log(s) nearby!`;
        }
      } else if (isDepositIntent) {
        action = 'deposit';
      } else if (isNavIntent || (explicitCoords && !isCollectIntent)) {
        action = 'go_to';
      } else if (/\b(eat|hungry)\b/i.test(lowerMsg)) {
        action = 'eat';
        actionArgs = {};
        reply = 'Eating!';
      } else if (/\b(follow|come)\b/i.test(lowerMsg)) {
        action = 'follow_player';
        actionArgs = {};
        reply = 'Following you!';
      }

      if (!modelDecided && isNegated && action !== 'stop' && action !== 'none') {
        action = 'none';
        actionArgs = {};
        reply = 'Okay, I will not do that.';
      }

      if (BOT_MODE === 'experiment' && !EXPERIMENT_ALLOWED_ACTIONS.has(action)) {
        console.log(`   [ExperimentGuard] Blocked non-experiment skill "${action}".`);
        action = 'none';
        actionArgs = {};
        pendingPlan = [];
        reply = 'In experiment mode, I can only run follow_player, go_to, collect_oak, deposit, or stop.';
      }

      // Validate and normalize action_args for Guard compliance
      if (action === 'go_to') {
        if (!hasPlayerNavigationIntent(playerMessage)) {
          action = 'none';
          actionArgs = {};
        } else {
          const targetEnt = findMatchingEntity(
            playerMessage,
            approvedEntities,
            actionArgs['target_entity_id'],
          );
          if (targetEnt && targetEnt.position) {
            actionArgs = { target_entity_id: targetEnt.entity_id };
            reply = `Navigating to "${targetEnt.name}" at (${targetEnt.position.x}, ${targetEnt.position.y}, ${targetEnt.position.z})!`;
          } else {
            action = 'none';
            actionArgs = {};
            reply =
              'That location is not in my Graph Memory yet. Say "go to X Y Z" or "remember this is home" first!';
          }
        }
      } else if (action === 'deposit') {
        const chestEnt = findMatchingEntity(
          playerMessage,
          approvedEntities,
          actionArgs['chest_entity_id'],
          'chest',
        );
        if (chestEnt && chestEnt.position) {
          actionArgs = { chest_entity_id: chestEnt.entity_id };
          reply = `Moving to chest at (${chestEnt.position.x}, ${chestEnt.position.y}, ${chestEnt.position.z}) to deposit logs!`;
        } else {
          action = 'none';
          actionArgs = {};
          reply =
            'No approved chest in my Graph Memory yet. Stand near a chest and say "remember this chest" first!';
        }
      } else if (action === 'chest_transfer') {
        const dir = actionArgs['direction'] === 'take' ? 'take' : 'put';
        const item = typeof actionArgs['item'] === 'string' ? actionArgs['item'] : 'all';
        const cnt = Number(actionArgs['count']);
        actionArgs = { direction: dir, item, ...(Number.isInteger(cnt) && cnt > 0 ? { count: cnt } : {}) };
      } else if (action === 'attack') {
        const target = typeof actionArgs['target'] === 'string' ? actionArgs['target'].toLowerCase() : 'hostile';
        const cnt = Number(actionArgs['count']);
        if (target !== 'hostile' && !worldAdapter.isKnownEntityType(target)) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that mob.';
        } else {
          actionArgs = { target, count: Number.isInteger(cnt) && cnt > 0 ? Math.min(cnt, 16) : 1 };
        }
      } else if (action === 'sleep') {
        actionArgs = {};
      } else if (action === 'use_block') {
        const ub = typeof actionArgs['block'] === 'string' && /^[a-z0-9_]+$/.test(actionArgs['block']) ? actionArgs['block'] : undefined;
        const st = ['open', 'close', 'toggle'].includes(String(actionArgs['state'])) ? String(actionArgs['state']) : undefined;
        actionArgs = { ...(ub ? { block: ub } : {}), ...(st ? { state: st } : {}), ...(actionArgs['all'] === true ? { all: true } : {}) };
      } else if (action === 'equip') {
        const item = typeof actionArgs['item'] === 'string' ? actionArgs['item'] : '';
        const slot = actionArgs['slot'];
        if (!worldAdapter.isKnownItem(item)) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that item.';
        } else {
          actionArgs = {
            item,
            ...(typeof slot === 'string' && ['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'].includes(slot) ? { slot } : {}),
          };
        }
      } else if (action === 'give_item') {
        const item = typeof actionArgs['item'] === 'string' ? actionArgs['item'] : 'all';
        const cnt = Number(actionArgs['count']);
        if (item !== 'all' && !worldAdapter.isKnownItem(item)) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that item.';
        } else {
          actionArgs = { item, ...(Number.isInteger(cnt) && cnt > 0 ? { count: cnt } : {}) };
        }
      } else if (action === 'farm') {
        const mode = actionArgs['mode'] === 'plant' ? 'plant' : 'harvest';
        const crop = typeof actionArgs['crop'] === 'string' ? actionArgs['crop'] : 'wheat';
        const cnt = Number(actionArgs['count']);
        if (!['wheat', 'carrots', 'potatoes', 'beetroots'].includes(crop)) {
          action = 'none';
          actionArgs = {};
          reply = 'I can only farm wheat, carrots, potatoes or beetroots.';
        } else {
          actionArgs = { mode, crop, count: Number.isInteger(cnt) && cnt > 0 ? Math.min(cnt, 64) : 16 };
        }
      } else if (action === 'fish') {
        const cnt = Number(actionArgs['count']);
        actionArgs = { count: Number.isInteger(cnt) && cnt > 0 ? Math.min(cnt, 16) : 3 };
      } else if (action === 'build') {
        const shape = typeof actionArgs['shape'] === 'string' ? actionArgs['shape'] : '';
        const block = typeof actionArgs['block'] === 'string' ? actionArgs['block'] : '';
        if (!['pillar', 'wall', 'floor', 'shelter', 'bridge'].includes(shape) || !worldAdapter.isKnownItem(block)) {
          action = 'none';
          actionArgs = {};
          reply = 'I can build a pillar, wall, floor, shelter or bridge from a known block.';
        } else {
          const dims: Record<string, number> = {};
          for (const key of ['width', 'height', 'length']) {
            const n = Number(actionArgs[key]);
            if (Number.isInteger(n) && n > 0) dims[key] = Math.min(n, 8);
          }
          actionArgs = { shape, block, ...dims };
        }
      } else if (action === 'pickup_items') {
        const r = Number(actionArgs['radius']);
        actionArgs = { radius: Number.isInteger(r) && r > 0 ? Math.min(r, 16) : 8 };
      } else if (action === 'set_behavior') {
        const behavior = actionArgs['behavior'];
        const rawEnabled = actionArgs['enabled'];
        const enabled = rawEnabled === true || rawEnabled === 'true' ? true : rawEnabled === false || rawEnabled === 'false' ? false : null;
        if ((behavior !== 'self_defense' && behavior !== 'auto_eat') || enabled === null) {
          action = 'none';
          actionArgs = {};
          reply = 'I can toggle self_defense or auto_eat on or off.';
        } else {
          actionArgs = { behavior, enabled };
        }
      } else if (action === 'place_block') {
        const block = typeof actionArgs['block'] === 'string' ? actionArgs['block'] : '';
        if (!worldAdapter.isKnownItem(block)) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that block.';
        } else {
          actionArgs = { block };
        }
      } else if (action === 'eat') {
        const food = actionArgs['item'];
        actionArgs = typeof food === 'string' && /^[a-z0-9_]+$/.test(food) ? { item: food } : {};
      } else if (action === 'mine_block') {
        const block = typeof actionArgs['block'] === 'string' ? actionArgs['block'] : '';
        const rawCount = Number(actionArgs['count']);
        if (!worldAdapter.isKnownBlock(block)) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that block.';
        } else {
          actionArgs = { block, count: Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 32) : 1 };
        }
      } else if (action === 'craft' || action === 'smelt') {
        const item = typeof actionArgs['item'] === 'string' ? actionArgs['item'] : '';
        const rawCount = Number(actionArgs['count']);
        if (!worldAdapter.isKnownItem(item) || (action === 'smelt' && !worldAdapter.canSmelt(item))) {
          action = 'none';
          actionArgs = {};
          reply = 'I do not know that item.';
        } else {
          actionArgs = { item, count: Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, action === 'smelt' ? 16 : 64) : 1 };
        }
      } else if (action === 'collect_oak') {
        const rawCount = Number(actionArgs['count']);
        const safeCount = Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 16) : 3;
        actionArgs = { count: safeCount };
      } else if (['unequip', 'forget_memory', 'approach', 'look_at', 'find'].includes(action)) {
        // Arguments are validated by the response schema and the skill itself.
      } else {
        actionArgs = {};
      }

      const memoryDecision: AgentResponse['memory_decision'] =
        candidate && suggestedPolicyAction === 'direct_approve'
          ? {
              candidate_id: candidate.candidate_id,
              decision: 'direct_approve',
              requires_confirmation: false,
              reason: 'Direct approval or explicit coordinates provided by player.',
            }
          : candidate && suggestedPolicyAction === 'skip_candidate'
            ? {
                candidate_id: candidate.candidate_id,
                decision: 'skip_candidate',
                requires_confirmation: false,
                reason: 'Candidate skipped by policy.',
              }
            : {
                candidate_id: null,
                decision: 'none',
                requires_confirmation: false,
                reason: 'No pending memory candidate this turn.',
              };

      if (action !== 'none') {
        sendInGameChat(bot, reply);
        replySentBeforeSkill = true;
      }

      return {
        reply,
        evidence_ids: memoryMode === 'M0' ? [] : validEvidenceIds,
        action,
        action_args: actionArgs,
        memory_decision: memoryDecision,
      };
    },
  };

  // Memory candidate detection by Gemini (deterministic settings); keyword extractor is the fallback.
  const callGeminiJson = async (systemPrompt: string, userPrompt: string): Promise<unknown> => {
    if (!googleApiKey) throw new Error('No Gemini API key.');
    const response = await fetch(`${googleBaseUrl}/models/${googleChatModel}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': googleApiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ parts: [{ text: userPrompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens: 256 },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data: any = await response.json();
    return JSON.parse(stripThinkingAndFences(String(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '')));
  };
  const candidateDetector = async (message: string, context: ExtractionContext) => {
    if (message.startsWith('[plan]')) return null;
    const result = await detectMemoryCandidateWithLlm(message, context, callGeminiJson);
    console.log(
      `   [Candidate] ${
        result === undefined
          ? 'Gemini failed -> keyword fallback'
          : result === null
            ? 'Gemini: nothing to remember'
            : `Gemini: ${result.candidate_type} "${result.proposed_entity?.name ?? result.summary}" ${JSON.stringify(result.features)}`
      }`,
    );
    return result;
  };

  const orchestrator = new CompanionOrchestrator({
    candidateDetector,
    config: app,
    world: worldAdapter,
    skillExecutor,
    model: modelAdapter,
    memoryStore,
    policyMode: effectivePolicyMode,
    policyInference,
    initialSnapshot: {
      entities: initialSnapshot.entities,
      relations: initialSnapshot.relations,
      embeddings: initialEmbeddings,
    },
  });
  orchestratorRef = orchestrator;
  worldAdapter.setEntityResolver((id) => orchestrator.getApprovedEntitiesMap().get(id));

  if (DASHBOARD_ENABLED) {
    await dashboard.start(Number(process.env['DASHBOARD_PORT'] ?? 3000));
    dashboard.updateState({
      botName: app.minecraft.bot_username,
      playerName: authorizedPlayer,
      chatModel: googleChatModel,
      memoryMode: app.memory_mode,
      policyMode: effectivePolicyMode,
      botMode: BOT_MODE,
      entityCount: initialSnapshot.entities.length,
      relationCount: initialSnapshot.relations.length,
      botStatus: 'connecting',
      lastAction: 'Connecting to server...',
    });
    dashboard.updateGraph({
      entities: initialSnapshot.entities.map((e) => ({
        entity_id: e.entity_id,
        type: e.type,
        name: e.name,
        position: e.position,
        ...(e.status ? { status: e.status } : {}),
      })),
      relations: initialSnapshot.relations.map((r) => ({
        relation_id: r.relation_id,
        from_entity_id: r.from_entity_id,
        to_entity_id: r.to_entity_id,
        type: r.type,
      })),
      highlightedSeedIds: [],
      highlightedGraphIds: [],
      highlightedRelationIds: [],
    });
    // Health/food/position changes are forwarded to the dashboard.
    bot.on('health', () => {
      const p = bot.entity?.position;
      dashboard.updateState({
        botHealth: bot.health,
        botFood: bot.food,
        botPosition: p ? { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) } : null,
      });
    });
    bot.on('end', () => dashboard.updateState({ botStatus: 'offline', lastAction: 'Disconnected.' }));
  }

  bot.on('login', () => {
    console.log(`✓ Connected to server as ${app.minecraft.bot_username}!`);
  });

  // LAN worlds force their own game mode on joining players; the bot must always stay in survival.
  const enforceSurvival = (): void => {
    const mode = bot.game?.gameMode;
    if (mode && mode !== 'survival') {
      console.log(`[GameMode] ${mode} -> survival`);
      bot.chat(`/gamemode survival ${bot.username}`);
    }
  };
  bot.on('game', enforceSurvival);
  bot.once('spawn', () => {
    setTimeout(enforceSurvival, 1500);
  });

  bot.on('spawn', () => {
    const pos = bot.entity.position;
    if (DASHBOARD_ENABLED) {
      dashboard.updateState({
        botStatus: 'online',
        botPosition: { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) },
        lastAction: 'Entered the world.',
      });
    }
    console.log(
      `✓ Spawned in world at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})!`,
    );
    const defaultMove = new Movements(bot);
    defaultMove.allowSprinting = true;
    defaultMove.allowParkour = true;
    defaultMove.canDig = true;
    // Enable scaffolding blocks (dirt, cobblestone, logs, planks) so pathfinder can build up when climbing
    for (const blockName of [
      'dirt',
      'cobblestone',
      'oak_planks',
      'birch_planks',
      'oak_log',
      'birch_log',
      'spruce_log',
    ]) {
      const itemType = (bot as any).registry?.itemsByName?.[blockName]?.id;
      if (typeof itemType === 'number') {
        defaultMove.scafoldingBlocks.push(itemType);
      }
    }
    bot.pathfinder.setMovements(defaultMove);

    setTimeout(() => {
      sendInGameChat(
        bot,
        `Ready (${app.memory_mode} | ${BOT_MODE} | ${effectivePolicyMode})! Try: "follow me", "stop", "collect 3 logs", "go to X Y Z", "remember this is home".`,
      );
    }, 1500);
  });

  // ===== Always-on background behaviors (auto-eat, self-defense) =====
  let skillBusy = false;
  let defending = false;
  let defenseController: AbortController | null = null;
  let defenseSuppressedUntil = 0;
  let autoEatBusy = false;
  let autoEatRetryAt = 0;

  // A player "stop" pauses self-defense for a while, aborts an ongoing fight and leaves the bed.
  function suppressBackgroundCombat(): void {
    defenseSuppressedUntil = Date.now() + 30000;
    defenseController?.abort('Stopped by player.');
    void worldAdapter.wakeUp();
  }

  // Auto-eat: eat the best safe food when hungry (or hurt and not full).
  bot.on('health', () => {
    if (!worldAdapter.isBehaviorEnabled('auto_eat') || autoEatBusy || bot.isSleeping) return;
    if (Date.now() < autoEatRetryAt) return;
    const food: number = bot.food ?? 20;
    const health: number = bot.health ?? 20;
    if (!(food < 14 || (health < 10 && food < 20))) return;
    autoEatBusy = true;
    const heldBefore: string | null = bot.heldItem?.name ?? null;
    void (async () => {
      try {
        const eaten = await worldAdapter.eatFood(null, new AbortController().signal);
        console.log(`   [AutoEat] Ate ${eaten.item}; hunger ${eaten.foodBefore} -> ${eaten.foodAfter}.`);
        if (heldBefore && heldBefore !== eaten.item) {
          const it = (bot.inventory?.items() ?? []).find((i: any) => i.name === heldBefore);
          if (it) await bot.equip(it, 'hand');
        }
      } catch (err) {
        console.log(`   [AutoEat] ${err instanceof Error ? err.message : String(err)}`);
        autoEatRetryAt = Date.now() + 20000;
      } finally {
        autoEatBusy = false;
      }
    })();
  });

  // Self-defense: fight hostile mobs within 6 blocks of the bot or the authorized player.
  setInterval(() => {
    if (defending || !bot.entity || !worldAdapter.isBehaviorEnabled('self_defense')) return;
    if (Date.now() < defenseSuppressedUntil || worldAdapter.isInCombat() || bot.isSleeping) return;
    const threat = worldAdapter.findThreat(6);
    if (!threat) return;
    defending = true;
    const controller = new AbortController();
    defenseController = controller;
    console.log(`   [SelfDefense] Fighting ${String(threat.name)} (${skillBusy ? 'in place' : 'chasing'}).`);
    void worldAdapter
      .defendAgainst(threat, controller.signal, !skillBusy)
      .then((killed) => {
        if (killed) console.log(`   [SelfDefense] ${String(threat.name)} defeated.`);
      })
      .catch((err: unknown) => {
        console.log(`   [SelfDefense] ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        defending = false;
        if (defenseController === controller) defenseController = null;
      });
  }, 500);

  async function handleCommandFromAuthorizedPlayer(username: string, message: string): Promise<void> {
    const trimmed = message.trim();
    if (!trimmed) return;

    const myTurnId = ++currentTurnCounter;
    // A new command ends continuous gaze tracking ("keep looking at me").
    worldAdapter.stopGazeTracking();
    console.log(`\n[Player #${myTurnId}] ${username}: ${trimmed}`);

    // If user explicitly says stop, disable continuous follow immediately
    if (/^(stop|wait|cancel|halt)$/i.test(trimmed)) {
      worldAdapter.disableContinuousFollow();
      suppressBackgroundCombat();
    }

    try {
      // 1. Observe visible blocks within 16 blocks and log to events.jsonl
      const visibleCandidates = worldAdapter.findVisibleObservationCandidates();
      if (visibleCandidates.length > 0) {
        const obsCount = await orchestrator.observeWorld(visibleCandidates);
        if (obsCount > 0) {
          console.log(`-> Observer: Recorded ${obsCount} new visible block event(s) to events.jsonl.`);
        }
      }

      // 2. If user provided explicit X Y Z coordinates in a collect command, pre-move to those coordinates
      const explicitCoords = parseExplicitCoordinates(trimmed);
      const isCollectWithCoords =
        explicitCoords !== null &&
        /\b(collect|chop|mine|gather|cut|get)\b/i.test(trimmed);

      if (isCollectWithCoords && explicitCoords) {
        console.log(
          `-> Moving to explicit coordinates (${explicitCoords.x}, ${explicitCoords.y}, ${explicitCoords.z}) before collecting logs...`,
        );
        worldAdapter.setTargetCollectionAnchor(explicitCoords);
        sendInGameChat(
          bot,
          `Moving to (${explicitCoords.x}, ${explicitCoords.y}, ${explicitCoords.z}) to collect logs...`,
        );
        replySentBeforeSkill = true;
        try {
          await worldAdapter.moveToPosition(explicitCoords, 3, new AbortController().signal);
        } catch (moveErr) {
          console.warn('! Pre-collect move warning:', moveErr);
        }
      }

      // 3. Run CompanionOrchestrator turn
      const playerState = worldAdapter.getAuthorizedPlayerState();
      const baseTurnPosition = playerState?.position ?? worldAdapter.getBotState().position;
      let turnPosition = baseTurnPosition;
      if (
        /\b(chest|barrel|sand[ıi]k)\b/i.test(trimmed) &&
        !/\b(go\s+to|where|deposit|put|take|withdraw)\b/i.test(trimmed)
      ) {
        const visibleChest = worldAdapter.findVisibleChestNear(
          baseTurnPosition,
          NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS,
        );
        if (visibleChest?.position) {
          turnPosition = {
            x: visibleChest.position.x,
            y: visibleChest.position.y,
            z: visibleChest.position.z,
          };
        }
      }
      if (!isCollectWithCoords) {
        replySentBeforeSkill = false;
      }

      skillBusy = true;
      let turnResult: Awaited<ReturnType<typeof orchestrator.handlePlayerMessage>>;
      try {
        turnResult = await orchestrator.handlePlayerMessage(username, trimmed, turnPosition);
      } finally {
        skillBusy = false;
      }
      if (turnResult.response?.action === 'stop') suppressBackgroundCombat();

      // Ignore output if a newer command superseded this turn
      if (myTurnId !== currentTurnCounter) {
        return;
      }

      if (DASHBOARD_ENABLED) {
        const p = bot.entity?.position;
        dashboard.updateState({
          lastAction: `${turnResult.status}${turnResult.response ? ` / ${turnResult.response.action}` : ''}${
            turnResult.skillResult ? ` [${turnResult.skillResult.status}]` : ''
          }`,
          botPosition: p ? { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) } : null,
        });

        // 1. Live LoS Radar
        const scan = worldAdapter.getSurroundingsScan(app.observation.max_distance_blocks);
        const botStateNow = worldAdapter.getBotState();
        dashboard.updateLosRadar({
          botPos: botStateNow.position,
          maxDistance: app.observation.max_distance_blocks,
          visibleBlocks: scan.visible.slice(0, 60).map((b) => ({ name: b.name, ...b.position })),
          hiddenBlocks: scan.hidden.slice(0, 60).map((b) => ({ name: b.name, ...b.position })),
        });

        // 2. Shadow M0 / M1 / M2 Retrieval Comparison & Graph Highlight
        const curEntities = orchestrator.getApprovedEntities();
        const curRelations = orchestrator.getApprovedRelations();
        const curEmbeddings = orchestrator.getEmbeddings();
        const m0Text = orchestrator.getRecentConversationText();
        const m0Tokens = estimateTokens(m0Text);

        let seedIds: string[] = [];
        let graphIds: string[] = [];
        let relIds: string[] = [];
        let m1Tokens = 0;
        let m1Count = 0;
        let m1Prev = 'No embeddings / query vector yet.';
        let m2Tokens = 0;
        let m2Count = 0;
        let m2RelCount = 0;
        let m2Prev = 'No embeddings / query vector yet.';

        if (lastQueryEmbedding.length > 0 && curEntities.length > 0) {
          const m1Shadow = retrieveM1Entities(
            lastQueryEmbedding,
            curEntities,
            curEmbeddings,
            DEFAULT_MEMORY_BUDGET_TOKENS,
          );
          m1Tokens = m1Shadow.totalTokens;
          m1Count = m1Shadow.retrievedEntities.length;
          m1Prev = m1Shadow.formattedPrompt;

          const graphStore = new GraphStore(curEntities, curRelations);
          const m2Shadow = retrieveM2Graph(
            lastQueryEmbedding,
            graphStore,
            curEmbeddings,
            3,
            2,
            DEFAULT_MEMORY_BUDGET_TOKENS,
          );
          m2Tokens = m2Shadow.totalTokens;
          m2Count = m2Shadow.graphEntities.length;
          m2RelCount = m2Shadow.traversedRelations.length;
          m2Prev = m2Shadow.formattedPrompt;

          seedIds = m2Shadow.seedEntities.map((e) => e.entity_id);
          graphIds = m2Shadow.graphEntities.map((e) => e.entity_id);
          relIds = m2Shadow.traversedRelations.map((r) => r.relation_id);
        }

        dashboard.updateRetrievalComparison({
          query: trimmed,
          activeMode: app.memory_mode,
          budgetTokens: DEFAULT_MEMORY_BUDGET_TOKENS,
          m0: { tokens: m0Tokens, preview: m0Text },
          m1: { tokens: m1Tokens, entityCount: m1Count, preview: m1Prev },
          m2: { tokens: m2Tokens, entityCount: m2Count, relationCount: m2RelCount, preview: m2Prev },
        });

        dashboard.updateGraph({
          entities: curEntities.map((e) => ({
            entity_id: e.entity_id,
            type: e.type,
            name: e.name,
            position: e.position,
            ...(e.status ? { status: e.status } : {}),
          })),
          relations: curRelations.map((r) => ({
            relation_id: r.relation_id,
            from_entity_id: r.from_entity_id,
            to_entity_id: r.to_entity_id,
            type: r.type,
          })),
          highlightedSeedIds: seedIds,
          highlightedGraphIds: graphIds,
          highlightedRelationIds: relIds,
        });

        // 3. F0 / F1 Bandit Decision Telemetry
        if (turnResult.candidate) {
          const cand = turnResult.candidate;
          const scored = policyInference
            ? policyInference.score(cand)
            : {
                action: cand.policy_action,
                qAsk: cand.policy_action === 'ask_confirmation' ? 1 : 0,
                qSkip: cand.policy_action === 'skip_candidate' ? 0.5 : 0,
                algorithm: 'F0-fixed-baseline',
              };
          if (turnResult.status === 'confirmation_handled') {
            cumulativeBanditReward += cand.status === 'approved' ? 1.0 : -0.25;
          }
          dashboard.addBanditDecision({
            candidateSummary: cand.proposed_entity?.name ?? cand.summary,
            candidateType: cand.candidate_type,
            algorithm: scored.algorithm,
            action: cand.policy_action,
            qAsk: scored.qAsk,
            qSkip: scored.qSkip,
            features: cand.features as unknown as Record<string, unknown>,
            cumulativeReward: Number(cumulativeBanditReward.toFixed(2)),
          });
        }
      }
      console.log(
        `-> Turn Status: ${turnResult.status} | Evidence: ${turnResult.retrievedEvidenceIds.length} | Reply: "${turnResult.reply}"`,
      );
      if (!replySentBeforeSkill) {
        sendInGameChat(bot, turnResult.reply);
      }

      if (turnResult.skillResult) {
        const sr = turnResult.skillResult;
        console.log(`-> Skill Result (${turnResult.response?.action}): [${sr.status}] ${sr.message}`);

        // Do not spam chat with internal "Superseded by new skill" cancellation messages
        if (sr.status === 'cancelled' && sr.message.includes('Superseded')) {
          return;
        }

        if (sr.status !== 'verified_success') {
          sendInGameChat(bot, `Note: ${sr.message}`);
        } else if (['craft', 'smelt', 'mine_block', 'eat', 'place_block', 'chest_transfer', 'attack', 'sleep', 'equip', 'give_item', 'use_block', 'farm', 'fish', 'build', 'pickup_items', 'set_behavior', 'unequip', 'forget_memory', 'approach', 'look_at', 'find'].includes(String(turnResult.response?.action))) {
          sendInGameChat(bot, `Done! ${sr.message}`);
        } else if (
          turnResult.response?.action === 'collect_oak' ||
          turnResult.response?.action === 'deposit' ||
          turnResult.response?.action === 'go_to'
        ) {
          const totalLogs = worldAdapter.getInventoryItemCount('oak_log');
          sendInGameChat(bot, `Done! (Total wood logs in inventory: ${totalLogs})`);
        }
      }

      // Continue a multi-step plan after a successful (or action-less) step.
      if (pendingPlan.length > 0 && myTurnId === currentTurnCounter) {
        const ok = !turnResult.skillResult || turnResult.skillResult.status === 'verified_success';
        if (!ok) {
          sendInGameChat(bot, `Plan stopped: ${pendingPlan.length} step(s) not done.`);
          pendingPlan = [];
        } else {
          const next = pendingPlan.shift()!;
          const candidate = {
            reply: `Next: ${next.action.replace(/_/g, ' ')}.`,
            evidence_ids: [],
            action: next.action,
            action_args: next.action_args,
            memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Plan step.' },
          };
          const parsedStep = agentResponseSchema.safeParse(candidate);
          if (!parsedStep.success) {
            sendInGameChat(bot, `Plan stopped: invalid step "${next.action}".`);
            pendingPlan = [];
          } else {
            forcedResponse = parsedStep.data;
            // The synthetic text carries navigation intent for go_to so the guard accepts it.
            const stepText = next.action === 'go_to' ? '[plan] go to the target' : `[plan] ${next.action.replace(/_/g, ' ')}`;
            await handleCommandFromAuthorizedPlayer(username, stepText);
          }
        }
      }
    } catch (err: unknown) {
      console.error('! Orchestrator turn error:', err);
      if (myTurnId === currentTurnCounter) {
        sendInGameChat(bot, 'Error processing command, please try again.');
      }
    }
  }

  bot.on('chat', async (username: string, message: string, translate: string | null) => {
    if (username === bot.username) return;
    console.log(`[Chat] ${username} (${String(translate)}): ${message}`);

    // Command feedback ("[Player: Set own game mode ...]", /say etc.) is not real player chat.
    // Command feedback (chat.type.admin), /say (chat.type.announcement) and command messages are filtered out.
    if (typeof translate === 'string' && /^(chat\.type\.(admin|announcement)|commands\.|gameMode\.)/.test(translate)) {
      console.log(`[System Message Ignored] (${translate}) ${username}: ${message}`);
      return;
    }

    // Uses the same authorization function and AppConfig as the orchestrator.
    if (!isAuthorizedPlayer(username, app)) {
      console.log(`[Unauthorized Chat] ${username}: ${message} (Ignored)`);
      return;
    }

    await handleCommandFromAuthorizedPlayer(username, message);
  });

  // Also allow sending commands from terminal stdin for automated/agent testing
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', async (line) => {
    const cmd = line.trim();
    if (!cmd) return;
    await handleCommandFromAuthorizedPlayer(authorizedPlayer, cmd);
  });

  bot.on('error', (err) => {
    console.error('! Bot Error:', err);
  });

  bot.on('kicked', (reason) => {
    console.warn('! Bot kicked:', reason);
  });

  bot.on('end', () => {
    console.log('Bot disconnected.');
  });
}

main().catch((err) => {
  console.error('Startup error:', err);
  process.exit(1);
});
