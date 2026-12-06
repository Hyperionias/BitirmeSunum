/**
 * Sleep skill.
 *
 * Sleeps in a nearby bed at night or during a thunderstorm, crafting and placing a
 * bed if none is nearby. Success is verified by the bot actually being asleep.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class SleepSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'sleep') {
      return { status: 'failed', message: 'Invalid skill call: expected sleep.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot sleep for an unauthorized player.' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const bed = await this.world.sleepInBed(signal);
        return {
          status: 'verified_success' as const,
          message: `Sleeping in the bed at (${bed.x}, ${bed.y}, ${bed.z}).`,
        };
      } catch (err) {
        await this.stop();
        throw err;
      }
    }, context);
    if (!outcome.ok) await this.stop();
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    try {
      await this.world.wakeUp();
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
