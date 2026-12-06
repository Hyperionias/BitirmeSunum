/**
 * Set-behavior skill.
 *
 * Turns an always-on background behavior (self_defense, auto_eat) on or off.
 * Success is verified by reading back the new state.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import type { BackgroundBehavior, SkillContext, SkillExecutor, SkillResult, SkillWorldAdapter } from './contracts.js';

const BEHAVIORS: readonly BackgroundBehavior[] = ['self_defense', 'auto_eat'];

export class SetBehaviorSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'set_behavior') {
      return { status: 'failed', message: 'Invalid skill call: expected set_behavior.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot change behaviors for an unauthorized player.' };
    }
    const behavior = response.action_args['behavior'];
    const enabled = response.action_args['enabled'];
    if (!BEHAVIORS.includes(behavior as BackgroundBehavior)) {
      return { status: 'failed', message: 'Invalid behavior (self_defense or auto_eat).' };
    }
    if (typeof enabled !== 'boolean') {
      return { status: 'failed', message: 'Invalid enabled flag (true or false).' };
    }
    if (context.signal.aborted) {
      return { status: 'cancelled', message: 'Cancelled before changing the behavior.' };
    }
    const state = this.world.setBackgroundBehavior(behavior as BackgroundBehavior, enabled);
    if (state !== enabled) {
      return { status: 'failed', message: `Could not change ${String(behavior)}.` };
    }
    return { status: 'verified_success', message: `${String(behavior)} is now ${enabled ? 'ON' : 'OFF'}.` };
  }

  async stop(): Promise<void> {
    // Nothing to clean up.
  }
}
