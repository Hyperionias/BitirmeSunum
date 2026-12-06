/**
 * Give-item skill.
 *
 * Walks to the authorized player and tosses the requested items to them. Success is
 * verified by the inventory decrease.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class GiveItemSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'give_item') {
      return { status: 'failed', message: 'Invalid skill call: expected give_item.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot give items to an unauthorized player.' };
    }
    const item = response.action_args['item'];
    const count = response.action_args['count'];
    if (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item)) {
      return { status: 'failed', message: 'Invalid item name.' };
    }
    if (item !== 'all' && !this.world.isKnownItem(item)) {
      return { status: 'failed', message: `Unknown item: ${item}.` };
    }
    if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count <= 0)) {
      return { status: 'failed', message: 'Invalid count (count must be a positive integer).' };
    }
    if (!this.world.getAuthorizedPlayerState()?.visible) {
      return { status: 'failed', message: 'I cannot see you; come closer so I can hand items over.' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const given = await this.world.giveItemToPlayer(item, typeof count === 'number' ? count : null, signal);
        if (given.total <= 0) {
          return { status: 'failed' as const, message: `I have no ${item === 'all' ? 'items' : item} to give.` };
        }
        return { status: 'verified_success' as const, message: `Gave you ${given.summary}.` };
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
