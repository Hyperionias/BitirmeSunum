/**
 * Pickup-items skill.
 *
 * Walks over dropped item entities nearby. Success is verified by the inventory gain.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class PickupItemsSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'pickup_items') {
      return { status: 'failed', message: 'Invalid skill call: expected pickup_items.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot pick up items for an unauthorized player.' };
    }
    const radius = response.action_args['radius'] ?? 8;
    if (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 1 || radius > 16) {
      return { status: 'failed', message: 'Invalid radius (1-16).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const result = await this.world.pickupNearbyItems(radius, signal);
        if (result.total <= 0) {
          return { status: 'failed' as const, message: `No items picked up within ${radius} blocks.` };
        }
        return { status: 'verified_success' as const, message: `Picked up ${result.summary}.` };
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
