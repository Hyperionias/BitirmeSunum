/**
 * Attack skill.
 *
 * Hunts or fights mobs of a given type ("hostile" = nearest hostile mob). Players,
 * villagers, golems and pets are never attacked. Kills are verified by the target
 * entity disappearing; drops are picked up afterwards.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Mob types that must never be attacked.
export const PROTECTED_MOB_TYPES: ReadonlySet<string> = new Set([
  'player', 'villager', 'wandering_trader', 'iron_golem', 'snow_golem', 'wolf', 'cat', 'parrot',
  'horse', 'donkey', 'mule', 'llama', 'trader_llama', 'allay', 'axolotl',
]);

export class AttackSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'attack') {
      return { status: 'failed', message: 'Invalid skill call: expected attack.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot attack for an unauthorized player.' };
    }
    const target = response.action_args['target'];
    const count = response.action_args['count'] ?? 1;
    if (typeof target !== 'string' || !/^[a-z0-9_]+$/.test(target)) {
      return { status: 'failed', message: 'Invalid target (mob type id or "hostile").' };
    }
    if (PROTECTED_MOB_TYPES.has(target)) {
      return { status: 'failed', message: `I will not attack ${target}.` };
    }
    if (target !== 'hostile' && !this.world.isKnownEntityType(target)) {
      return { status: 'failed', message: `Unknown mob type: ${target}.` };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 16) {
      return { status: 'failed', message: 'Invalid count (1-16).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const result = await this.world.attackMobs(target, count, signal);
        if (result.killed <= 0) {
          return { status: 'failed' as const, message: `Could not kill any ${target}.` };
        }
        const drops = result.pickedUp > 0 ? ` Picked up ${result.pickedUp} item(s).` : '';
        if (result.killed < count) {
          return { status: 'failed' as const, message: `Killed only ${result.killed}/${count} ${target}.${drops}` };
        }
        return { status: 'verified_success' as const, message: `Killed ${result.killed} ${target}.${drops}` };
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
