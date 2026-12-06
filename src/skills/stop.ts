/**
 * stop.ts - Skill for safely stopping all movement and tasks.
 *
 * This module resets the bot's movement (pathfinder), digging, open containers
 * and active tasks, bringing the bot to a standstill.
 *
 * Input: AgentResponse ('stop' action), SkillContext.
 * Output: SkillResult (verified_success or failed).
 * Role: one of the five allowed core skills; provides emergency stop.
 */

import type { AgentResponse } from '../llm/response-schema.js';
import {
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Class that implements the stop action and ends all movement.
export class StopSkill implements SkillExecutor {
  constructor(
    // World access and bot control adapter.
    private readonly world: SkillWorldAdapter,
    // Optional callback triggered on task cancellation.
    private readonly onCancelActiveTask?: (() => void) | undefined,
  ) {}

  // Runs the stop command and verifies the bot position did not change.
  async execute(_response: AgentResponse, _context: SkillContext): Promise<SkillResult> {
    // Record the position before the operation.
    const posBefore = this.world.getBotState().position;
    // Stop all movement, tasks and interactions.
    await this.stop();
    // Get the position after the operation.
    const posAfter = this.world.getBotState().position;

    // Return failure if the bot position did not stay fixed.
    if (posBefore.x !== posAfter.x || posBefore.y !== posAfter.y || posBefore.z !== posAfter.z) {
      return {
        status: 'failed',
        message: 'Bot position did not stay fixed after stopping.',
      };
    }

    // Confirm it was stopped successfully.
    return {
      status: 'verified_success',
      message: 'Active task, movement, digging and open container stopped safely.',
    };
  }

  // Safely stops all subsystems and cleans up resources.
  async stop(): Promise<void> {
    try {
      // Cancel the active task controller, if any.
      this.onCancelActiveTask?.();
    } catch {
      // A cancel-callback error does not block other cleanup steps.
    }

    try {
      // Clear the pathfinder route and goal.
      this.world.clearPathfinderGoal();
    } catch {
      // Pathfinder cleanup errors are swallowed.
    }

    try {
      // Reset direction and movement control keys.
      this.world.clearControlStates();
    } catch {
      // Control-key cleanup errors are swallowed.
    }

    try {
      // End digging or block-breaking.
      this.world.stopDigging();
    } catch {
      // Dig-stop errors are swallowed.
    }

    try {
      // Close open chest or other container windows.
      await this.world.closeActiveContainer();
    } catch {
      // Container close errors are swallowed.
    }
  }
}
