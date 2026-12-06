/**
 * Block mining (mine_block) skill.
 *
 * The bot mines blocks of the given type (crafting a suitable tool if needed).
 * If the block the player is looking at is given as target, it mines that first.
 * Success is verified by the number of blocks broken.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export const MAX_MINE_COUNT = 32;

export class MineBlockSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'mine_block') {
      return { status: 'failed', message: 'Invalid skill call: expected mine_block.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start mining for an unauthorized player.' };
    }
    const block = response.action_args['block'];
    const count = response.action_args['count'];
    if (typeof block !== 'string' || !/^[a-z0-9_]+$/.test(block)) {
      return { status: 'failed', message: 'Invalid block name.' };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
      return { status: 'failed', message: 'Invalid count (count must be a positive integer).' };
    }
    if (count > MAX_MINE_COUNT) {
      return { status: 'failed', message: `Requested count (${count}) exceeds the limit (${MAX_MINE_COUNT}).` };
    }
    if (!this.world.isKnownBlock(block)) {
      return { status: 'failed', message: `Unknown block: ${block}.` };
    }

    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      let mined = 0;
      try {
        mined = await this.world.mineBlocks(block, count, signal);
      } finally {
        await this.stop();
      }
      if (mined < count) {
        return { status: 'failed' as const, message: `Mining could not be verified: ${mined}/${count} ${block} broken.` };
      }
      return { status: 'verified_success' as const, message: `Mined ${mined} ${block}.` };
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
