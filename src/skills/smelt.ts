/**
 * Furnace smelting/cooking (smelt) skill.
 *
 * The bot prepares the input material and fuel, finds/crafts/places a furnace,
 * takes the product and verifies the inventory increase.
 *
 * Input: AgentResponse (smelt action, item and count), SkillContext.
 * Output: SkillResult.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Maximum items smeltable in a single call (~10 s per item).
export const MAX_SMELT_COUNT = 16;

export class SmeltSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'smelt') {
      return { status: 'failed', message: 'Invalid skill call: expected smelt.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start furnace operation for an unauthorized player.' };
    }
    const item = response.action_args['item'];
    const count = response.action_args['count'];
    if (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item)) {
      return { status: 'failed', message: 'Invalid item name (item).' };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
      return { status: 'failed', message: 'Invalid count (count must be a positive integer).' };
    }
    if (count > MAX_SMELT_COUNT) {
      return { status: 'failed', message: `Requested count (${count}) exceeds the limit (${MAX_SMELT_COUNT}).` };
    }
    if (!this.world.isKnownItem(item) || !this.world.canSmelt(item)) {
      return { status: 'failed', message: `Unknown item or not smeltable: ${item}.` };
    }

    const before = this.world.getInventoryItemCount(item);
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        await this.world.smeltItem(item, count, signal);
      } finally {
        await this.stop();
      }
      const after = this.world.getInventoryItemCount(item);
      const delta = after - before;
      if (delta < count) {
        return { status: 'failed' as const, message: `Smelting could not be verified: ${delta}/${count} ${item} added to inventory.` };
      }
      return {
        status: 'verified_success' as const,
        message: `Smelted ${delta} ${item} and verified the inventory increase (${before} -> ${after}).`,
      };
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    for (const cleanup of [
      () => this.world.stopDigging(),
      () => this.world.clearPathfinderGoal(),
      () => this.world.clearControlStates(),
    ]) {
      try {
        cleanup();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
    try {
      await this.world.closeActiveContainer();
    } catch {
      // Cleanup errors are swallowed.
    }
  }
}
