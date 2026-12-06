/**
 * Look-at skill: turns the bot's head toward the player, the block the player is looking at,
 * or the nearest block of a kind. Verified by the resulting view direction.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import { runWithTimeoutAndAbort, type SkillContext, type SkillExecutor, type SkillResult, type SkillWorldAdapter } from './contracts.js';

export class LookAtSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'look_at') {
      return { status: 'failed', message: 'Invalid skill call: expected look_at.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot act for an unauthorized player.' };
    }
    const target = response.action_args['target'] ?? 'player';
    if (typeof target !== 'string' || !/^[a-z0-9_]+$/.test(target)) {
      return { status: 'failed', message: 'Invalid target.' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      const keep = response.action_args['keep'] === true;
      const name = await this.world.lookAtTarget(target, signal, keep);
      return { status: 'verified_success' as const, message: keep ? `Keeping my eyes on ${name}.` : `Looking at ${name}.` };
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    // Nothing to clean up.
  }
}
