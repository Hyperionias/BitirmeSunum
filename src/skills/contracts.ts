/**
 * Skill contracts and shared helpers.
 *
 * This module defines the shared types used by skills, the world adapter interface
 * and timeout/cancellation helpers.
 *
 * Input: response, context and world access from calling skills.
 * Output: SkillResult, timeout/cancellation results and helper returns.
 * Role in the project: the shared contract layer all allowed skills are built
 * on.
 */
import type { Entity, EntityId, Position } from '../domain/types.js';
import type { AgentResponse } from '../llm/response-schema.js';

// Action names the model can produce that belong to the allowed skill set.
export type SkillName = Exclude<AgentResponse['action'], 'none'>;

// Status and message returned when a skill finishes.
export interface SkillResult {
  readonly status: 'verified_success' | 'failed' | 'cancelled' | 'timed_out';
  readonly message: string;
}

// Context needed to execute a skill: signal, timeout, authorization.
export interface SkillContext {
  readonly signal: AbortSignal;
  readonly timeout_ms: number;
  // The real player's go request and target-record approval are verified before execution.
  readonly player_authorized: boolean;
  readonly player_navigation_requested?: boolean | undefined;
  readonly max_replans?: number | undefined;
}

// Run/stop interface every skill must implement.
export interface SkillExecutor {
  execute(response: AgentResponse, context: SkillContext): Promise<SkillResult>;
  stop(): Promise<void>;
}

// Helper type that looks up an entity record from an approved entity ID.
export type ApprovedEntityLookup = (entityId: EntityId) => Entity | undefined;

// Session interface covering work with an open chest.
export interface ChestSession {
  getChestItemCount(itemName: string): number;
  depositItems(itemName: string, count: number, signal: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

// Equipment slots a skill can equip an item into (mineflayer destination names).
export type EquipSlot = 'hand' | 'off-hand' | 'head' | 'torso' | 'legs' | 'feet';
// Structures the build skill can produce.
export type BuildShape = 'pillar' | 'wall' | 'floor' | 'shelter' | 'bridge';
// Crops the farm skill can harvest or plant.
export type FarmCrop = 'wheat' | 'carrots' | 'potatoes' | 'beetroots';
// Always-on background behaviors that can be toggled by the player.
export type BackgroundBehavior = 'self_defense' | 'auto_eat';

// The single interface skills use to access the game world.
export interface SkillWorldAdapter {
  getBotState(): {
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
  };
  getAuthorizedPlayerState(): {
    readonly username: string;
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
    readonly visible: boolean;
  } | null;
  resolveApprovedEntity(entityId: EntityId): Entity | undefined;
  moveToPosition(target: Position, maxDistanceBlocks: number, signal: AbortSignal): Promise<void>;
  followPlayerStep(target: Position, followDistanceBlocks: number, signal: AbortSignal): Promise<void>;
  findVisibleOakLogs(): readonly Position[];
  mineAndCollectOakLog(blockPosition: Position, signal: AbortSignal): Promise<void>;
  getInventoryItemCount(itemName: string): number;
  // Does the item name exist in the game registry?
  isKnownItem(itemName: string): boolean;
  // Crafts the item, preparing intermediate materials and a crafting table if needed (until the inventory reaches the target).
  craftItem(itemName: string, count: number, signal: AbortSignal): Promise<void>;
  // Can the item be produced in a furnace (by output name)?
  canSmelt(itemName: string): boolean;
  // Does the block name exist in the game registry?
  isKnownBlock(blockName: string): boolean;
  // Searches (exploring if needed) for a cave/village/block kind/mob and walks to it.
  findAndGoTo(target: string, radius: number, signal: AbortSignal): Promise<{ name: string; position: Position; distance: number }>;
  // Turns the head toward "player", "looked_at" or the nearest block of a kind; returns what it looks at.
  lookAtTarget(target: string, signal: AbortSignal, keep?: boolean): Promise<string>;
  // Walks next to a perceived target: block kind/id, "looked_at" or "player"; returns final distance.
  approachTarget(target: string, signal: AbortSignal): Promise<{ name: string; position: Position; distance: number }>;
  // Puts/takes items ("all" or an item name) into/from the looked-at or nearest chest.
  transferWithChest(
    direction: 'put' | 'take',
    item: string,
    count: number | null,
    signal: AbortSignal,
  ): Promise<{ total: number; summary: string; chest: Position }>;
  // Places the block (crafting it if missing) at the looked-at face or next to the bot; returns the placed position.
  placeBlock(blockName: string, signal: AbortSignal): Promise<Position>;
  // Eats the given food (or the best safe food in inventory); throws if impossible.
  eatFood(itemName: string | null, signal: AbortSignal): Promise<{ item: string; foodBefore: number; foodAfter: number }>;
  // Mines blocks of the given type (the targeted block first, if any); returns the number of blocks broken.
  mineBlocks(blockName: string, count: number, signal: AbortSignal): Promise<number>;
  // Prepares input and fuel and smelts in a furnace; collects the product into inventory.
  smeltItem(itemName: string, count: number, signal: AbortSignal): Promise<void>;
  isInventoryFull(): boolean;
  // Does the entity (mob) type exist in the game registry?
  isKnownEntityType(entityName: string): boolean;
  // Hunts/fights mobs of the given type ("hostile" = nearest hostile); never players, villagers, golems or pets.
  // Returns the number of verified kills (entity disappeared) and picked-up drops.
  attackMobs(target: string, count: number, signal: AbortSignal): Promise<{ killed: number; pickedUp: number }>;
  // Sleeps in a nearby bed (crafting and placing one if needed); returns the bed position once asleep.
  sleepInBed(signal: AbortSignal): Promise<Position>;
  // Leaves the bed if sleeping.
  wakeUp(): Promise<void>;
  // Equips the item into the given (or auto-detected) slot; returns the slot used after verification.
  equipItem(itemName: string, slot: EquipSlot | null, signal: AbortSignal): Promise<EquipSlot>;
  // Wears the best armor piece from the inventory in every armor slot; returns the names worn.
  equipAllArmor(signal: AbortSignal): Promise<string[]>;
  // Takes off the given slot(s) ("all" = armor + hands, "armor" = 4 armor slots); returns removed item names.
  unequipSlots(
    slot: 'all' | 'armor' | 'head' | 'torso' | 'legs' | 'feet' | 'hand' | 'off-hand',
    signal: AbortSignal,
  ): Promise<string[]>;
  // Walks to the authorized player and tosses the items ("all" or a name); returns the verified amount.
  giveItemToPlayer(itemName: string, count: number | null, signal: AbortSignal): Promise<{ total: number; summary: string }>;
  // Activates (right-clicks) the block the player is looking at; change is the verified state change, if any.
  useTargetBlock(
    signal: AbortSignal,
    options?: { block?: string | undefined; state?: 'open' | 'close' | 'toggle' | undefined; all?: boolean | undefined },
  ): Promise<{ block: string; position: Position; change: string | null }>;
  // Harvests mature crops (replanting them) or tills and plants new ones; done = crops harvested/planted.
  farmCrops(mode: 'harvest' | 'plant', crop: FarmCrop, count: number, signal: AbortSignal): Promise<{ done: number; extra: number }>;
  // Fishes until the given number of catches; returns the verified catches.
  fishItems(count: number, signal: AbortSignal): Promise<{ caught: number; summary: string }>;
  // Builds the structure from the block; returns the number of target cells filled and required.
  buildStructure(
    shape: BuildShape,
    blockName: string,
    dims: { width: number | null; height: number | null; length: number | null },
    signal: AbortSignal,
  ): Promise<{ placed: number; required: number }>;
  // Walks over dropped items within the radius; returns the verified inventory gain.
  pickupNearbyItems(radius: number, signal: AbortSignal): Promise<{ total: number; summary: string }>;
  // Turns a background behavior on/off; returns the new state.
  setBackgroundBehavior(behavior: BackgroundBehavior, enabled: boolean): boolean;
  openChestSession(chestPosition: Position, signal: AbortSignal): Promise<ChestSession>;
  clearPathfinderGoal(): void;
  clearControlStates(): void;
  stopDigging(): void;
  closeActiveContainer(): Promise<void>;
}

// Computes the 3D Euclidean distance between two positions.
export function euclideanDistance3D(a: Position, b: Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// Produces a timed_out or cancelled result based on the abort signal's reason.
export function classifyAbortSignal(signal: AbortSignal, fallbackMessage: string): SkillResult {
  const reason = typeof signal.reason === 'string' ? signal.reason : '';
  // Produces timed_out if the abort reason indicates a timeout.
  if (
    reason.toLowerCase().includes('timeout') ||
    (signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
  ) {
    return {
      status: 'timed_out',
      message: reason || 'Skill exceeded its time limit.',
    };
  }
  return {
    status: 'cancelled',
    message: reason || fallbackMessage,
  };
}

// Runs a skill operation under a time limit and cancellation chain.
export async function runWithTimeoutAndAbort<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  context: SkillContext,
): Promise<{ ok: true; value: T } | { ok: false; result: SkillResult }> {
  // Return a result directly if cancelled before starting.
  if (context.signal.aborted) {
    return { ok: false, result: classifyAbortSignal(context.signal, 'Skill was cancelled before starting.') };
  }

  // Sets up a skill-specific abort controller and links it to the parent signal.
  const timeoutController = new AbortController();
  const onParentAbort = () => {
    timeoutController.abort(context.signal.reason ?? 'Cancelled');
  };
  context.signal.addEventListener('abort', onParentAbort, { once: true });

  // Sets up the timer that aborts the task when time runs out.
  const timer = setTimeout(() => {
    timeoutController.abort('Skill timeout exceeded');
  }, context.timeout_ms);

  // Runs the operation; returns the appropriate result on timeout or cancellation.
  try {
    const value = await operation(timeoutController.signal);
    if (timeoutController.signal.aborted) {
      return {
        ok: false,
        result: classifyAbortSignal(timeoutController.signal, 'Skill was cancelled during execution.'),
      };
    }
    return { ok: true, value };
  } catch (err) {
    if (timeoutController.signal.aborted) {
      return {
        ok: false,
        result: classifyAbortSignal(timeoutController.signal, 'Skill was cancelled during execution.'),
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      result: { status: 'failed', message },
    };
  // Always clears the timer and removes the listener.
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener('abort', onParentAbort);
  }
}
