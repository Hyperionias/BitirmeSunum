/**
 * Forget-memory skill: removes approved memory entities (and their relations) on the
 * player's explicit request. The deletion itself is performed by the orchestrator callback.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import type { SkillContext, SkillExecutor, SkillResult } from './contracts.js';

export type ForgetCallback = (target: string) => Promise<string[]>;

export class ForgetMemorySkill implements SkillExecutor {
  constructor(private readonly forget?: ForgetCallback) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'forget_memory') {
      return { status: 'failed', message: 'Invalid skill call: expected forget_memory.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot change memory for an unauthorized player.' };
    }
    const target = response.action_args['target'];
    if (typeof target !== 'string' || !(target === 'all' || /^ent_.+$/.test(target))) {
      return { status: 'failed', message: 'Invalid target (use "all" or an ent_ ID).' };
    }
    if (!this.forget) {
      return { status: 'failed', message: 'Memory editing is not available in this runtime.' };
    }
    const removed = await this.forget(target);
    if (removed.length === 0) {
      return { status: 'failed', message: 'No matching memory record to forget.' };
    }
    return { status: 'verified_success', message: `Forgot ${removed.length} record(s): ${removed.join(', ')}.` };
  }

  async stop(): Promise<void> {
    // Nothing to clean up.
  }
}
