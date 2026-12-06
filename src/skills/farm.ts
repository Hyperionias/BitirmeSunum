/**
 * Farm skill.
 *
 * harvest: breaks mature crops nearby, collects the drops and replants.
 * plant: tills dirt near water with a hoe (crafted if missing) and plants the crop.
 * Success is verified by the number of crops actually harvested/planted.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type FarmCrop,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

const CROPS: readonly FarmCrop[] = ['wheat', 'carrots', 'potatoes', 'beetroots'];

export class FarmSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'farm') {
      return { status: 'failed', message: 'Invalid skill call: expected farm.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot farm for an unauthorized player.' };
    }
    const mode = response.action_args['mode'];
    const crop = response.action_args['crop'];
    const count = response.action_args['count'] ?? 16;
    if (mode !== 'harvest' && mode !== 'plant') {
      return { status: 'failed', message: 'Invalid mode (harvest or plant).' };
    }
    if (!CROPS.includes(crop as FarmCrop)) {
      return { status: 'failed', message: 'Invalid crop (wheat, carrots, potatoes, beetroots).' };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 64) {
      return { status: 'failed', message: 'Invalid count (1-64).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const result = await this.world.farmCrops(mode, crop as FarmCrop, count, signal);
        if (result.done <= 0) {
          return {
            status: 'failed' as const,
            message: mode === 'harvest' ? `No mature ${String(crop)} nearby.` : `Could not plant any ${String(crop)}.`,
          };
        }
        return {
          status: 'verified_success' as const,
          message:
            mode === 'harvest'
              ? `Harvested ${result.done} ${String(crop)} and replanted ${result.extra}.`
              : `Planted ${result.done} ${String(crop)} (tilled ${result.extra} block(s)).`,
        };
      } finally {
        await this.stop();
      }
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    for (const cleanup of [() => this.world.clearPathfinderGoal(), () => this.world.clearControlStates(), () => this.world.stopDigging()]) {
      try {
        cleanup();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
  }
}
