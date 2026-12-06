/**
 * Approach skill: walk to something the bot can currently perceive — the nearest block of a
 * kind ("chest", "bed", "furnace", "door", "water", or an exact block id), the block the player
 * is looking at, or the player. Unlike go_to it does not use memory records.
 * Verified by the final distance to the target.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class ApproachSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'approach') {
      return { status: 'failed', message: 'Invalid skill call: expected approach.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot move for an unauthorized player.' };
    }
    const target = response.action_args['target'];
    if (typeof target !== 'string' || !/^[a-z0-9_]+$/.test(target)) {
      return { status: 'failed', message: 'Invalid target.' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const r = await this.world.approachTarget(target, signal);
        if (r.distance > 3) {
          return { status: 'failed' as const, message: `Could not get close to ${r.name} (${r.distance.toFixed(1)} blocks away).` };
        }
        return {
          status: 'verified_success' as const,
          message: `Reached ${r.name} at (${r.position.x}, ${r.position.y}, ${r.position.z}).`,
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
