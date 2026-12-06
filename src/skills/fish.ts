/**
 * Fish skill.
 *
 * Crafts a fishing rod if missing, walks to nearby water and fishes until the
 * requested number of catches. Success is verified by the inventory gain.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class FishSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'fish') {
      return { status: 'failed', message: 'Invalid skill call: expected fish.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot fish for an unauthorized player.' };
    }
    const count = response.action_args['count'];
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 16) {
      return { status: 'failed', message: 'Invalid count (1-16).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const result = await this.world.fishItems(count, signal);
        if (result.caught <= 0) {
          return { status: 'failed' as const, message: 'Caught nothing.' };
        }
        if (result.caught < count) {
          return { status: 'failed' as const, message: `Caught only ${result.caught}/${count}: ${result.summary}.` };
        }
        return { status: 'verified_success' as const, message: `Caught ${result.summary}.` };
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
