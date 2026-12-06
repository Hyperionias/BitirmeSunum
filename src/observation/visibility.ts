/**
 * Visibility helpers.
 *
 * This module checks whether the bot can see a target using distance and line-of-sight
 * rules. The observation layer only stores data that passes this check
 * in memory.
 *
 * Input: bot and target positions, max distance, line-of-sight info.
 * Output: VisibilityCheckResult (visible, distance, reason).
 * Role in the project: safety layer that prevents blocks behind walls or too far away
 * from leaking into memory.
 */
import type { Position } from '../domain/types.js';

// Maximum distance (in blocks) at which the bot can observe a block.
export const DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS = 16;

// Interface carrying the result of a visibility check.
export interface VisibilityCheckResult {
  readonly visible: boolean;
  readonly distance: number;
  readonly reason?: string | undefined;
}

// Computes the 3D Euclidean distance between two positions.
export function euclideanDistance3D(a: Position, b: Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// Checks whether the target is visible using distance and line-of-sight rules.
export function isTargetVisible(
  botPosition: Position,
  targetPosition: Position,
  maxDistanceBlocks: number = DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS,
  hasLineOfSight: boolean = true,
): VisibilityCheckResult {
  // First computes the distance between the bot and the target.
  const distance = euclideanDistance3D(botPosition, targetPosition);

  // If the distance limit is exceeded, the target is considered invisible.
  if (distance > maxDistanceBlocks) {
    return {
      visible: false,
      distance,
      reason: `Distance limit exceeded: ${distance.toFixed(1)} > ${maxDistanceBlocks} blocks`,
    };
  }

  // If line of sight is blocked, the target is considered invisible.
  if (!hasLineOfSight) {
    return {
      visible: false,
      distance,
      reason: 'Line of sight blocked (behind a wall or an opaque block).',
    };
  }

  // If both checks pass, the target is considered visible.
  return {
    visible: true,
    distance,
  };
}
