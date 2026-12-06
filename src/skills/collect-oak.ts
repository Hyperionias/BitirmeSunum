/**
 * Oak log (oak_log) collection skill.
 *
 * This module manages the bot breaking visible oak_log blocks and picking them
 * into inventory. It includes authorization, count limit, inventory-full and replan
 * checks.
 *
 * Input: AgentResponse (collect_oak action and count), SkillContext.
 * Output: SkillResult (verified_success or failed/cancelled/timed_out).
 * Role in the project: implements wood collection, one of the five allowed skills.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  classifyAbortSignal,
  euclideanDistance3D,
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Item name to look for in the inventory.
export const OAK_LOG_ITEM_NAME = 'oak_log';
// Maximum number of oak_log collectable in a single call.
export const MAX_COLLECT_OAK_COUNT = 16;
// Default replan allowance.
export const DEFAULT_COLLECT_MAX_REPLANS = 2;

// Skill class implementing the oak_log collection workflow.
export class CollectOakSkill implements SkillExecutor {
  // Stores the world adapter and the maximum collection count.
  constructor(
    private readonly world: SkillWorldAdapter,
    private readonly maxAllowedCount = MAX_COLLECT_OAK_COUNT,
  ) {}

  // Validates and runs the collection task and verifies the inventory increase.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Fail immediately for a wrong action type.
    if (response.action !== 'collect_oak') {
      return { status: 'failed', message: 'Invalid skill call: expected collect_oak.' };
    }

    // Collection does not start without player authorization.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start oak collection for an unauthorized player.' };
    }

    // Reads the requested count field and checks its type.
    const rawCount = response.action_args['count'];
    // Rejects if count is not a positive integer.
    if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount <= 0) {
      return { status: 'failed', message: 'Invalid oak log count (count must be a positive integer).' };
    }

    // The allowed upper limit cannot be exceeded.
    if (rawCount > this.maxAllowedCount) {
      return {
        status: 'failed',
        message: `Requested oak log count (${rawCount}) exceeds the allowed limit (${this.maxAllowedCount}).`,
      };
    }

    // Prepares the target count, replan limit and initial inventory count.
    const targetCount = rawCount;
    const maxReplans = context.max_replans ?? DEFAULT_COLLECT_MAX_REPLANS;
    const initialOakCount = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);

    // Runs the collection loop under time and cancellation limits.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        // Resets the replan counter.
        let replanCount = 0;

        // Loops until the target count is reached.
        while (this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount < targetCount) {
          // Ends the task if a cancellation signal arrived.
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Oak collection task was cancelled.');
          }

          // Cannot continue collecting if the inventory is full.
          if (this.world.isInventoryFull()) {
            const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
            return {
              status: 'failed' as const,
              message: `Inventory full; oak collection stopped (${collectedSoFar}/${targetCount} collected).`,
            };
          }

          // Gets the current visible oak_log positions.
          const visibleLogs = this.world.findVisibleOakLogs();
          if (visibleLogs.length === 0) {
            const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
            return {
              status: 'failed' as const,
              message:
                collectedSoFar > 0
                  ? `Partial collection: no more visible oak_log (${collectedSoFar}/${targetCount} added to inventory).`
                  : 'No reachable oak_log found in the visible area.',
            };
          }

          // Sorts by distance to start from the nearest block.
          const botPos = this.world.getBotState().position;
          const sortedLogs = [...visibleLogs].sort(
            (a, b) => euclideanDistance3D(botPos, a) - euclideanDistance3D(botPos, b),
          );
          const nextLog = sortedLogs[0];
          if (!nextLog) {
            break;
          }

          // Records the inventory count before breaking.
          const countBeforeMine = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);

          // Tries to break the selected block; an error consumes a replan.
          try {
            await this.world.mineAndCollectOakLog(nextLog, signal);
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Oak collection task was cancelled.');
            }
            replanCount++;
            if (replanCount > maxReplans) {
              const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
              const errMsg = err instanceof Error ? err.message : String(err);
              return {
                status: 'failed' as const,
                message: `Oak collection exceeded the replan limit (${maxReplans}) (${collectedSoFar}/${targetCount}): ${errMsg}`,
              };
            }
            continue;
          }

          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Oak collection task was cancelled.');
          }

          // Verifies the real increase by comparing the count after breaking.
          const countAfterMine = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);
          if (countAfterMine <= countBeforeMine) {
            replanCount++;
            if (replanCount > maxReplans) {
              const collectedSoFar = countAfterMine - initialOakCount;
              return {
                status: 'failed' as const,
                message: `Block broken but the item could not be picked up (${collectedSoFar}/${targetCount} collected).`,
              };
            }
          }
        }

        // After the loop, computes the total increase and verifies the target.
        const finalOakCount = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);
        const collectedDelta = finalOakCount - initialOakCount;

        if (collectedDelta < targetCount) {
          return {
            status: 'failed' as const,
            message: `Inventory verification failed: ${collectedDelta}/${targetCount} oak_log collected.`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `Successfully collected ${collectedDelta} oak_log and verified the inventory increase (${initialOakCount} -> ${finalOakCount}).`,
        };
      // However the task ends, clears digging and movement state.
      } finally {
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Clears digging, pathfinding and control states; swallows errors.
  async stop(): Promise<void> {
    try {
      this.world.stopDigging();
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
