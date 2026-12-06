/**
 * Craft skill.
 *
 * The bot crafts the requested item (e.g. wooden_axe), preparing intermediate materials
 * (planks, sticks) and a crafting table if needed. Success is verified by inventory increase.
 *
 * Input: AgentResponse (craft action, item and count), SkillContext.
 * Output: SkillResult.
 * Role in the project: crafting ability in survival mode.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Maximum number of items craftable in a single call.
export const MAX_CRAFT_COUNT = 64;

export class CraftSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'craft') {
      return { status: 'failed', message: 'Invalid skill call: expected craft.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start crafting for an unauthorized player.' };
    }

    const item = response.action_args['item'];
    const count = response.action_args['count'];
    if (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item)) {
      return { status: 'failed', message: 'Invalid item name (item).' };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
      return { status: 'failed', message: 'Invalid craft count (count must be a positive integer).' };
    }
    if (count > MAX_CRAFT_COUNT) {
      return { status: 'failed', message: `Requested count (${count}) exceeds the limit (${MAX_CRAFT_COUNT}).` };
    }
    if (!this.world.isKnownItem(item)) {
      return { status: 'failed', message: `Unknown item: ${item}.` };
    }

    const before = this.world.getInventoryItemCount(item);
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        await this.world.craftItem(item, count, signal);
      } finally {
        await this.stop();
      }
      const after = this.world.getInventoryItemCount(item);
      const delta = after - before;
      if (delta < count) {
        return {
          status: 'failed' as const,
          message: `Craft could not be verified: ${delta}/${count} ${item} added to inventory.`,
        };
      }
      return {
        status: 'verified_success' as const,
        message: `Crafted ${delta} ${item} and verified the inventory increase (${before} -> ${after}).`,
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
  }
}
