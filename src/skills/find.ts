/**
 * Find skill: searches the loaded world for something (a cave, a village, water, an ore, a tree,
 * a block id, or a mob type), exploring outward in a spiral if it is not in view, then walks to it.
 * Verified by the final distance to the found target.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export const MAX_FIND_RADIUS = 256;

export class FindSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'find') {
      return { status: 'failed', message: 'Invalid skill call: expected find.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot search for an unauthorized player.' };
    }
    const target = response.action_args['target'];
    const radius = response.action_args['radius'] ?? 128;
    if (typeof target !== 'string' || !/^[a-z0-9_]+$/.test(target)) {
      return { status: 'failed', message: 'Invalid target.' };
    }
    if (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 16 || radius > MAX_FIND_RADIUS) {
      return { status: 'failed', message: `Invalid radius (16-${MAX_FIND_RADIUS}).` };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const r = await this.world.findAndGoTo(target, radius, signal);
        const at = `(${r.position.x}, ${r.position.y}, ${r.position.z})`;
        if (r.distance > 4) {
          return {
            status: 'failed' as const,
            message: `Found ${r.name} at ${at} but could not reach it (${r.distance.toFixed(1)} blocks away).`,
          };
        }
        return {
          status: 'verified_success' as const,
          message: `Found ${r.name} at ${at}. Say "remember this is the ${target}" to save it.`,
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
