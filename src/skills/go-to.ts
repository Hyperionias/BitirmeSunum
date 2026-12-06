/**
 * go-to.ts - Skill for going to a verified target.
 *
 * This module makes the bot plan a safe route only to positions approved by the
 * player and backed by evidence.
 * Without player approval or an explicit go request, or if the target is not in
 * approved memory, it never fabricates coordinates and refuses to move.
 *
 * Input: AgentResponse ('go_to' action and target_entity_id), SkillContext.
 * Output: SkillResult (verified_success or failed/cancelled/timed_out).
 * Role: manages travel between locations, one of the five allowed core skills.
 */

import type { EntityId } from '../domain/types.js';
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

// Arrival acceptance distance to the target (in blocks).
export const GO_TO_ARRIVAL_RADIUS_BLOCKS = 2;
// Default number of route replan attempts.
export const DEFAULT_GO_TO_MAX_REPLANS = 2;

// Skill class managing the workflow of going to an approved target.
export class GoToSkill implements SkillExecutor {
  constructor(
    // World access and movement adapter.
    private readonly world: SkillWorldAdapter,
    // Arrival acceptance radius.
    private readonly arrivalRadiusBlocks = GO_TO_ARRIVAL_RADIUS_BLOCKS,
  ) {}

  // Validates and plans the go-to task and confirms arrival.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Reject immediately if the action name is not 'go_to'.
    if (response.action !== 'go_to') {
      return { status: 'failed', message: 'Invalid skill call: expected go_to.' };
    }

    // Movement cannot start without player authorization or approval.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'go_to cannot run without player approval.' };
    }

    // Reject if no explicit go/navigation request came from a real player.
    if (context.player_navigation_requested === false) {
      return {
        status: 'failed',
        message: "go_to cannot run until the real player's explicit go request is verified.",
      };
    }

    // Check the target_entity_id argument.
    const rawTargetId = response.action_args['target_entity_id'];
    if (typeof rawTargetId !== 'string' || !rawTargetId.startsWith('ent_')) {
      return { status: 'failed', message: 'Invalid or missing target_entity_id.' };
    }

    const targetEntityId = rawTargetId as EntityId;
    // Resolve the target entity only from approved persistent memory.
    const targetEntity = this.world.resolveApprovedEntity(targetEntityId);

    // If it is not in approved memory, coordinates cannot be fabricated.
    if (!targetEntity) {
      return {
        status: 'failed',
        message: `Target record (${targetEntityId}) not found in approved memory; coordinates cannot be fabricated.`,
      };
    }

    // Reject if there is no verified evidence event ID.
    if (targetEntity.evidence_ids.length === 0) {
      return {
        status: 'failed',
        message: `No verified evidence event ID for target record (${targetEntityId}).`,
      };
    }

    // If the target position is not recorded, it cannot be guessed.
    if (targetEntity.position === null) {
      return {
        status: 'failed',
        message: `Position of target record (${targetEntityId}) is unknown; coordinates cannot be guessed.`,
      };
    }

    // Compare the bot's current state with the target's world and dimension.
    const initialBot = this.world.getBotState();
    if (
      initialBot.world_id !== targetEntity.world_id ||
      initialBot.dimension !== targetEntity.dimension
    ) {
      return {
        status: 'failed',
        message: `Target (${targetEntityId}) is in a different world or dimension (${targetEntity.world_id}/${targetEntity.dimension}).`,
      };
    }

    const targetPosition = targetEntity.position;
    const maxReplans = context.max_replans ?? DEFAULT_GO_TO_MAX_REPLANS;

    // Run the movement under timeout and cancellation protection.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        let attempt = 0;
        let lastError: string | undefined;

        // Try the route up to the replan allowance.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Go-to task was cancelled.');
          }

          try {
            // Move toward the target with the pathfinder.
            await this.world.moveToPosition(targetPosition, this.arrivalRadiusBlocks, signal);
            lastError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Go-to task was cancelled.');
            }
            lastError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Return an error if the target was not reached after all replans.
        if (lastError !== undefined) {
          return {
            status: 'failed' as const,
            message: `No safe path found to target (${targetEntityId}) (${maxReplans} replans attempted): ${lastError}`,
          };
        }

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Go-to task was cancelled.');
        }

        // Verify bot state and dimension after arrival.
        const finalBot = this.world.getBotState();
        if (
          finalBot.world_id !== targetEntity.world_id ||
          finalBot.dimension !== targetEntity.dimension
        ) {
          return {
            status: 'failed' as const,
            message: 'World or dimension verification failed on arrival.',
          };
        }

        // Compute the remaining distance and confirm it is within the arrival radius.
        const distance = euclideanDistance3D(finalBot.position, targetPosition);
        if (distance > this.arrivalRadiusBlocks) {
          return {
            status: 'failed' as const,
            message: `Could not get close enough to the target (${distance.toFixed(2)} > ${this.arrivalRadiusBlocks} blocks).`,
          };
        }

        // Return the successful arrival result.
        return {
          status: 'verified_success' as const,
          message: `Reached approved target (${targetEntity.name}, ${targetEntityId}) at ${distance.toFixed(2)} blocks.`,
        };
      } finally {
        // Clean up when movement ends.
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Resets the pathfinder goal and movement keys.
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
