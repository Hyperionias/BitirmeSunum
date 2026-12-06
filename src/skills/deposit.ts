/**
 * deposit.ts - Skill for depositing items into an approved chest.
 *
 * This module lets the bot safely transfer allowed items in its inventory (oak logs / oak_log)
 * into a chest approved by the player.
 * The chest position and evidence event ID are verified in approved memory;
 * after the transfer, both the bot inventory decrease and the chest content
 * increase are verified two-way.
 *
 * Input: AgentResponse ('deposit' action and chest_entity_id), SkillContext.
 * Output: SkillResult (verified_success or failed/cancelled/timed_out).
 * Role: manages chest deposit, one of the five allowed core skills.
 */

import type { EntityId, Position } from '../domain/types.js';
import type { AgentResponse } from '../llm/response-schema.js';
import { OAK_LOG_ITEM_NAME } from './collect-oak.js';
import {
  type ChestSession,
  classifyAbortSignal,
  euclideanDistance3D,
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Chest approach acceptance distance (in blocks).
export const CHEST_APPROACH_RADIUS_BLOCKS = 2;
// Maximum allowed distance for chest interaction.
export const CHEST_INTERACTION_MAX_BLOCKS = 4;
// Default route replan allowance.
export const DEFAULT_DEPOSIT_MAX_REPLANS = 2;
// Maximum distance from a recorded chest coordinate to search for a visible chest block.
export const NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS = 6;

/** Candidate chest block evaluated for line-of-sight visibility and proximity. */
export interface VisibleChestCandidate {
  readonly position: Position;
  readonly visible: boolean;
}

/**
 * Selects the nearest line-of-sight visible chest within maxRadiusBlocks of a recorded
 * position (handles memories recorded at the player's standing spot next to a chest).
 */
export function selectNearestVisibleChest(
  recordedPosition: Position,
  candidates: readonly VisibleChestCandidate[],
  maxRadiusBlocks = NEARBY_CHEST_RESOLVE_RADIUS_BLOCKS,
): Position | null {
  let bestPos: Position | null = null;
  let bestDist = Infinity;
  for (const candidate of candidates) {
    if (!candidate.visible) continue;
    const dist = euclideanDistance3D(recordedPosition, candidate.position);
    if (dist <= maxRadiusBlocks && dist < bestDist) {
      bestDist = dist;
      bestPos = candidate.position;
    }
  }
  return bestPos;
}

// Skill class managing the item transfer workflow to an approved chest.
export class DepositSkill implements SkillExecutor {
  constructor(
    // World access and chest interaction adapter.
    private readonly world: SkillWorldAdapter,
    // Item name allowed to be deposited into the chest.
    private readonly allowedItemName = OAK_LOG_ITEM_NAME,
  ) {}

  // Validates and runs the deposit operation and confirms the change.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Reject immediately if the action name is not 'deposit'.
    if (response.action !== 'deposit') {
      return { status: 'failed', message: 'Invalid skill call: expected deposit.' };
    }

    // Reject if the command is from an unauthorized player.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start chest deposit for an unauthorized player.' };
    }

    // Check the chest_entity_id argument.
    const rawChestId = response.action_args['chest_entity_id'];
    if (typeof rawChestId !== 'string' || !rawChestId.startsWith('ent_')) {
      return { status: 'failed', message: 'Invalid or missing chest_entity_id.' };
    }

    const chestEntityId = rawChestId as EntityId;
    // Resolve the chest record only from approved memory.
    const chestEntity = this.world.resolveApprovedEntity(chestEntityId);

    // Reject if the chest is not found in approved memory.
    if (!chestEntity) {
      return {
        status: 'failed',
        message: `Chest record (${chestEntityId}) not found in approved memory.`,
      };
    }

    // Reject if the target record is not of chest type.
    if (chestEntity.type !== 'chest') {
      return {
        status: 'failed',
        message: `Target record (${chestEntityId}) is not a chest (type: ${chestEntity.type}).`,
      };
    }

    // Reject if there is no verified evidence event ID.
    if (chestEntity.evidence_ids.length === 0) {
      return {
        status: 'failed',
        message: `No verified evidence event ID for chest record (${chestEntityId}).`,
      };
    }

    // Reject if the chest position is unknown.
    if (chestEntity.position === null) {
      return {
        status: 'failed',
        message: `Position of chest record (${chestEntityId}) is unknown.`,
      };
    }

    // Verify the bot and the chest are in the same world and dimension.
    const botInitial = this.world.getBotState();
    if (
      botInitial.world_id !== chestEntity.world_id ||
      botInitial.dimension !== chestEntity.dimension
    ) {
      return {
        status: 'failed',
        message: `Chest (${chestEntityId}) is in a different world or dimension (${chestEntity.world_id}/${chestEntity.dimension}).`,
      };
    }

    // Check whether the bot inventory has the item to deposit.
    const initialBotItemCount = this.world.getInventoryItemCount(this.allowedItemName);
    if (initialBotItemCount <= 0) {
      return {
        status: 'failed',
        message: `No allowed item (${this.allowedItemName}) in inventory to deposit.`,
      };
    }

    const chestPosition = chestEntity.position;
    const maxReplans = context.max_replans ?? DEFAULT_DEPOSIT_MAX_REPLANS;

    // Run the deposit workflow under timeout and cancellation protection.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      let chestSession: ChestSession | undefined;
      try {
        let attempt = 0;
        let lastMoveError: string | undefined;

        // Plan and walk the route to the chest.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Chest deposit task was cancelled.');
          }
          try {
            await this.world.moveToPosition(chestPosition, CHEST_APPROACH_RADIUS_BLOCKS, signal);
            lastMoveError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Chest deposit task was cancelled.');
            }
            lastMoveError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Return an error if the chest could not be reached.
        if (lastMoveError !== undefined) {
          return {
            status: 'failed' as const,
            message: `Could not reach chest (${chestEntityId}) (${maxReplans} replans attempted): ${lastMoveError}`,
          };
        }

        // Check world and dimension while next to the chest.
        const botAtChest = this.world.getBotState();
        if (
          botAtChest.world_id !== chestEntity.world_id ||
          botAtChest.dimension !== chestEntity.dimension
        ) {
          return {
            status: 'failed' as const,
            message: 'World or dimension mismatch detected next to the chest.',
          };
        }

        // Check the final distance to the chest.
        const distance = euclideanDistance3D(botAtChest.position, chestPosition);
        if (distance > CHEST_INTERACTION_MAX_BLOCKS) {
          return {
            status: 'failed' as const,
            message: `Chest is not within interaction distance (${distance.toFixed(2)} > ${CHEST_INTERACTION_MAX_BLOCKS} blocks).`,
          };
        }

        // Record the bot's item count before opening the chest.
        const botCountBefore = this.world.getInventoryItemCount(this.allowedItemName);
        // Open a chest interaction session.
        chestSession = await this.world.openChestSession(chestPosition, signal);
        // Record the current item count in the chest.
        const chestCountBefore = chestSession.getChestItemCount(this.allowedItemName);

        // Transfer items into the chest.
        await chestSession.depositItems(this.allowedItemName, botCountBefore, signal);

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Chest deposit task was cancelled.');
        }

        // Take counts after the transfer.
        const botCountAfter = this.world.getInventoryItemCount(this.allowedItemName);
        const chestCountAfter = chestSession.getChestItemCount(this.allowedItemName);

        // Compute the deltas.
        const botDelta = botCountBefore - botCountAfter;
        const chestDelta = chestCountAfter - chestCountBefore;

        // The inventory must have decreased and the chest increased by the same amount.
        if (botDelta <= 0 || chestDelta <= 0 || botDelta !== chestDelta) {
          return {
            status: 'failed' as const,
            message: `Chest and inventory change could not be verified (inventory decrease: ${botDelta}, chest increase: ${chestDelta}).`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `Deposited ${chestDelta} ${this.allowedItemName} into the approved chest (${chestEntityId}) and verified the chest content increase.`,
        };
      } finally {
        // Safely close the chest session.
        if (chestSession !== undefined) {
          try {
            await chestSession.close();
          } catch {
            // Container close errors are swallowed.
          }
        }
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Resets all movement and container interactions.
  async stop(): Promise<void> {
    try {
      await this.world.closeActiveContainer();
    } catch {
      // Cleanup errors are swallowed.
    }
    try {
      this.world.clearPathfinderGoal();
    } catch {
      // Cleanup errors are swallowed.
    }
    try {
      this.world.clearControlStates();
    } catch {
      // Cleanup errors are swallowed.
    }
  }
}
