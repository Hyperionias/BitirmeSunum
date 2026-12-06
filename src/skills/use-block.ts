/**
 * Use-block skill.
 *
 * Activates (right-clicks) the block the player is looking at: doors, trapdoors,
 * fence gates, levers, buttons, bells, note blocks and similar. A state change is
 * verified where the block has an open/powered property.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

export class UseBlockSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'use_block') {
      return { status: 'failed', message: 'Invalid skill call: expected use_block.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot use blocks for an unauthorized player.' };
    }
    const block = response.action_args['block'];
    const state = response.action_args['state'];
    const all = response.action_args['all'];
    if (block !== undefined && (typeof block !== 'string' || !/^[a-z0-9_]+$/.test(block))) {
      return { status: 'failed', message: 'Invalid block name.' };
    }
    if (state !== undefined && state !== 'open' && state !== 'close' && state !== 'toggle') {
      return { status: 'failed', message: 'Invalid state (open, close, toggle).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const used = await this.world.useTargetBlock(signal, {
          block: typeof block === 'string' ? block : undefined,
          state: state as 'open' | 'close' | 'toggle' | undefined,
          all: all === true,
        });
        const pos = `(${used.position.x}, ${used.position.y}, ${used.position.z})`;
        return {
          status: 'verified_success' as const,
          message: used.change ? `Used ${used.block} at ${pos}: ${used.change}.` : `Used ${used.block} at ${pos}.`,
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
