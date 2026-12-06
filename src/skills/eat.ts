/**
 * Eat skill.
 *
 * The bot eats the best safe food in its inventory (or the requested item).
 * Success is verified by a hunger increase or the food item being consumed.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class EatSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'eat') {
      return { status: 'failed', message: 'Invalid skill call: expected eat.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start eating for an unauthorized player.' };
    }
    const item = response.action_args['item'];
    if (item !== undefined && (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item))) {
      return { status: 'failed', message: 'Invalid food name (item).' };
    }

    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      const eaten = await this.world.eatFood(typeof item === 'string' ? item : null, signal);
      return {
        status: 'verified_success' as const,
        message: `Ate ${eaten.item}; hunger ${eaten.foodBefore} -> ${eaten.foodAfter}.`,
      };
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    try {
      this.world.clearControlStates();
    } catch {
      // Cleanup errors are swallowed.
    }
  }
}
