/**
 * Build skill.
 *
 * Builds a simple structure (pillar, wall, floor, shelter or bridge) from one block
 * type at the looked-at position or in front of the bot, gathering/crafting the
 * blocks first. Success is verified by counting the filled target cells.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type BuildShape,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

const SHAPES: readonly BuildShape[] = ['pillar', 'wall', 'floor', 'shelter', 'bridge'];

function readDim(value: unknown): number | null | 'invalid' {
  if (value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 8) return 'invalid';
  return value;
}

export class BuildSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'build') {
      return { status: 'failed', message: 'Invalid skill call: expected build.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot build for an unauthorized player.' };
    }
    const shape = response.action_args['shape'];
    const block = response.action_args['block'];
    if (!SHAPES.includes(shape as BuildShape)) {
      return { status: 'failed', message: 'Invalid shape (pillar, wall, floor, shelter, bridge).' };
    }
    if (typeof block !== 'string' || !/^[a-z0-9_]+$/.test(block) || !this.world.isKnownItem(block)) {
      return { status: 'failed', message: 'Invalid or unknown block.' };
    }
    const width = readDim(response.action_args['width']);
    const height = readDim(response.action_args['height']);
    const length = readDim(response.action_args['length']);
    if (width === 'invalid' || height === 'invalid' || length === 'invalid') {
      return { status: 'failed', message: 'Invalid size (width/height/length must be 1-8).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const result = await this.world.buildStructure(shape as BuildShape, block, { width, height, length }, signal);
        if (result.required > 0 && result.placed >= result.required) {
          return { status: 'verified_success' as const, message: `Built a ${String(shape)} of ${block} (${result.placed} blocks).` };
        }
        return { status: 'failed' as const, message: `Built only ${result.placed}/${result.required} blocks of the ${String(shape)}.` };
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
