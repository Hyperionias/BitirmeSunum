/**
 * Unequip skill: takes off armor / empties hand slots back into the inventory.
 * Verified by reading the equipment slots afterwards.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export const UNEQUIP_TARGETS = ['all', 'armor', 'head', 'torso', 'legs', 'feet', 'hand', 'off-hand'] as const;

export class UnequipSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'unequip') {
      return { status: 'failed', message: 'Invalid skill call: expected unequip.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot unequip items for an unauthorized player.' };
    }
    const slot = response.action_args['slot'] ?? 'armor';
    if (typeof slot !== 'string' || !(UNEQUIP_TARGETS as readonly string[]).includes(slot)) {
      return { status: 'failed', message: `Invalid slot (${UNEQUIP_TARGETS.join(', ')}).` };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      const removed = await this.world.unequipSlots(slot as (typeof UNEQUIP_TARGETS)[number], signal);
      if (removed.length === 0) {
        return { status: 'failed' as const, message: 'Nothing is equipped there.' };
      }
      return { status: 'verified_success' as const, message: `Took off ${removed.join(', ')}.` };
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    // Nothing to clean up.
  }
}
