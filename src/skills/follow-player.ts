/**
 * follow-player.ts - Skill for following the authorized player.
 *
 * This module makes the bot follow only the authorized and visible player at a safe
 * distance. It does not walk to estimated coordinates if the player is not visible,
 * and stops moving if the player leaves sight during following.
 *
 * Input: AgentResponse ('follow_player' action), SkillContext.
 * Output: SkillResult (verified_success or failed/cancelled/timed_out).
 * Role: runs player escorting, one of the five allowed core skills.
 */

import type { AgentResponse } from '../llm/response-schema.js';
import {
  classifyAbortSignal,
  euclideanDistance3D,
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Default player follow distance (in blocks).
export const DEFAULT_FOLLOW_DISTANCE_BLOCKS = 2;
// Default route replan allowance.
export const DEFAULT_MAX_REPLANS = 2;

// Skill class that follows the authorized player step by step.
export class FollowPlayerSkill implements SkillExecutor {
  constructor(
    // World access and movement adapter.
    private readonly world: SkillWorldAdapter,
    // Maximum distance to keep while following.
    private readonly followDistanceBlocks = DEFAULT_FOLLOW_DISTANCE_BLOCKS,
  ) {}

  // Validates the follow task, checks visibility and moves toward the player.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Reject immediately if the action name is not 'follow_player'.
    if (response.action !== 'follow_player') {
      return { status: 'failed', message: 'Invalid skill call: expected follow_player.' };
    }

    // Following cannot start if the player is not authorized.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot start following for an unauthorized player.' };
    }

    const maxReplans = context.max_replans ?? DEFAULT_MAX_REPLANS;

    // Run the follow loop under timeout and cancellation protection.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        // Get the authorized player's current state.
        const player = this.world.getAuthorizedPlayerState();
        // Cannot go to estimated coordinates if the player is missing or out of the bot's sight.
        if (!player || !player.visible) {
          await this.stop();
          return {
            status: 'failed' as const,
            message: 'Authorized player is not visible; not walking to estimated coordinates.',
          };
        }

        // Verify the bot and the player are in the same world and dimension.
        const botInitial = this.world.getBotState();
        if (botInitial.world_id !== player.world_id || botInitial.dimension !== player.dimension) {
          await this.stop();
          return {
            status: 'failed' as const,
            message: 'Authorized player is in a different world or dimension.',
          };
        }

        let attempt = 0;
        let lastError: string | undefined;

        // Run the follow step up to the replan allowance.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Follow task was cancelled.');
          }

          // Confirm the player is still visible before each step.
          const currentPlayer = this.world.getAuthorizedPlayerState();
          if (!currentPlayer || !currentPlayer.visible) {
            await this.stop();
            return {
              status: 'failed' as const,
              message: 'Authorized player left sight during following; movement stopped.',
            };
          }

          try {
            // Take a follow step toward the player's current position.
            await this.world.followPlayerStep(currentPlayer.position, this.followDistanceBlocks, signal);
            lastError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Follow task was cancelled.');
            }
            lastError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Report an error if no route could be built despite all attempts.
        if (lastError !== undefined) {
          return {
            status: 'failed' as const,
            message: `Follow route not found (${maxReplans} replans attempted): ${lastError}`,
          };
        }

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Follow task was cancelled.');
        }

        // Re-verify player and bot state after following.
        const finalPlayer = this.world.getAuthorizedPlayerState();
        const finalBot = this.world.getBotState();

        if (!finalPlayer || !finalPlayer.visible) {
          return {
            status: 'failed' as const,
            message: 'Authorized player is not visible at the end of following.',
          };
        }

        if (finalBot.world_id !== finalPlayer.world_id || finalBot.dimension !== finalPlayer.dimension) {
          return {
            status: 'failed' as const,
            message: 'World or dimension mismatch detected at the end of following.',
          };
        }

        // Compute the final distance to the player and confirm it is within the allowed range.
        const distance = euclideanDistance3D(finalBot.position, finalPlayer.position);
        if (distance > this.followDistanceBlocks) {
          return {
            status: 'failed' as const,
            message: `Bot is not within the allowed distance of the authorized player (${distance.toFixed(2)} > ${this.followDistanceBlocks}).`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `Following authorized player (${finalPlayer.username}) at ${distance.toFixed(2)} blocks.`,
        };
      } finally {
        // Clean up when movement ends.
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Resets the pathfinder goal and movement states.
  async stop(): Promise<void> {
    try {
      this.world.clearPathfinderGoal();
    } catch {
      // Cleanup errors are swallowed.
    }
    try {
      this.world.clearControlStates();
    } catch {
      // Cleanup errors are swallowed.
    }
  }
}
