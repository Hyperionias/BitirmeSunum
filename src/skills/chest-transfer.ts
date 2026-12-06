/**
 * Chest transfer skill (general storage).
 *
 * Puts items into, or takes items from, the container the player is looking at
 * (or the nearest chest/barrel). Unlike `deposit`, it does not require an approved
 * memory record and works with any item. Success is verified by the inventory change.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class ChestTransferSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'chest_transfer') {
      return { status: 'failed', message: 'Invalid skill call: expected chest_transfer.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot use chests for an unauthorized player.' };
    }
    const direction = response.action_args['direction'];
    const item = response.action_args['item'];
    const count = response.action_args['count'];
    if (direction !== 'put' && direction !== 'take') {
      return { status: 'failed', message: 'Invalid direction (put or take).' };
    }
    if (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item)) {
      return { status: 'failed', message: 'Invalid item name (item).' };
    }
    if (item !== 'all' && !this.world.isKnownItem(item)) {
      return { status: 'failed', message: `Unknown item: ${item}.` };
    }
    if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count <= 0)) {
      return { status: 'failed', message: 'Invalid count (count must be a positive integer).' };
    }

    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const moved = await this.world.transferWithChest(
          direction,
          item,
          typeof count === 'number' ? count : null,
          signal,
        );
        if (moved.total <= 0) {
          return {
            status: 'failed' as const,
            message: direction === 'put' ? `Nothing to put (${item}).` : `Chest has no ${item}.`,
          };
        }
        return {
          status: 'verified_success' as const,
          message: `${direction === 'put' ? 'Put' : 'Took'} ${moved.summary} ${direction === 'put' ? 'into' : 'from'} the chest at (${moved.chest.x}, ${moved.chest.y}, ${moved.chest.z}).`,
        };
      } finally {
        await this.stop();
      }
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    try {
      await this.world.closeActiveContainer();
    } catch {
      // Cleanup errors are swallowed.
    }
    for (const cleanup of [() => this.world.clearPathfinderGoal(), () => this.world.clearControlStates()]) {
      try {
        cleanup();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
  }
}
