/**
 * Place-block skill.
 *
 * Places a block from the inventory (crafting it first if missing) at the block face
 * the player is looking at, or next to the bot. Success is verified by reading the
 * world at the target position.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class PlaceBlockSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'place_block') {
      return { status: 'failed', message: 'Invalid skill call: expected place_block.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot place blocks for an unauthorized player.' };
    }
    const block = response.action_args['block'];
    if (typeof block !== 'string' || !/^[a-z0-9_]+$/.test(block)) {
      return { status: 'failed', message: 'Invalid block name.' };
    }
    if (!this.world.isKnownItem(block)) {
      return { status: 'failed', message: `Unknown item: ${block}.` };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const pos = await this.world.placeBlock(block, signal);
        return {
          status: 'verified_success' as const,
          message: `Placed ${block} at (${pos.x}, ${pos.y}, ${pos.z}).`,
        };
      } finally {
        await this.stop();
      }
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    for (const cleanup of [() => this.world.clearPathfinderGoal(), () => this.world.clearControlStates()]) {
      try {
        cleanup();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
  }
}
