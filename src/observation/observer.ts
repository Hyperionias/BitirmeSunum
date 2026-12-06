/**
 * World observer (WorldObserver).
 *
 * This module validates blocks seen by the bot and converts them into memory events
 * (MemoryEvent). It produces new events only for blocks that pass line-of-sight and
 * distance checks and differ from the previous observation.
 *
 * Input: BlockObservationCandidate (position, block type, line-of-sight info).
 * Output: MemoryEvent | null (null if none can be produced).
 * Role in the project: the main component of the observation layer that turns raw
 * data into safe memory records.
 */
import { randomUUID } from 'node:crypto';
import type { Position } from '../domain/types.js';
import type { SkillWorldAdapter } from '../skills/contracts.js';
import type { MemoryEvent } from './events.js';
import { DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS, isTargetVisible } from './visibility.js';

// Defines the input data of a single block to be evaluated as an observation candidate.
export interface BlockObservationCandidate {
  readonly position: Position;
  readonly block_type: string;
  readonly has_line_of_sight: boolean;
}

// Observer that checks seen blocks and produces non-duplicate memory events.
export class WorldObserver {
  // Position key -> last observed block type; filters repeated events.
  private lastObservedFingerprints = new Map<string, string>();

  // Stores the world adapter and the observation distance limit.
  constructor(
    private readonly world: SkillWorldAdapter,
    private readonly maxDistanceBlocks: number = DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS,
  ) {}

  /**
   * Produces auditable events only for blocks that pass line-of-sight and distance checks.
   * Raw loaded blocks are filtered; blocks behind walls or beyond 16 blocks are not recorded.
   */
  observeBlock(candidate: BlockObservationCandidate): MemoryEvent | null {
    // Gets the bot's current world, dimension and position.
    const botState = this.world.getBotState();
    // Checks whether the candidate block is within line of sight and the distance limit.
    const visibilityCheck = isTargetVisible(
      botState.position,
      candidate.position,
      this.maxDistanceBlocks,
      candidate.has_line_of_sight,
    );

    // No event is produced for an invisible candidate.
    if (!visibilityCheck.visible) {
      return null;
    }

    // A fixed key is derived from the position to track changes at the same location.
    const locKey = `${candidate.position.x},${candidate.position.y},${candidate.position.z}`;
    const previousType = this.lastObservedFingerprints.get(locKey);

    // No duplicate event is produced if the block type has not changed.
    if (previousType === candidate.block_type) {
      // Do not produce duplicate events for unchanged blocks (filtering).
      return null;
    }

    // Records the new block type as the latest observed state.
    this.lastObservedFingerprints.set(locKey, candidate.block_type);

    // Creates a memory event from the validated observation.
    const event: MemoryEvent = {
      schema_version: '1.0',
      event_id: `evt_${randomUUID()}`,
      event_type: 'observation',
      source: 'bot_observation',
      world_id: botState.world_id,
      dimension: botState.dimension,
      observed_at: new Date().toISOString(),
      position: candidate.position,
      summary: `Observed ${candidate.block_type} block (distance: ${visibilityCheck.distance.toFixed(1)}).`,
      evidence: {
        block_type: candidate.block_type,
        line_of_sight: candidate.has_line_of_sight,
        distance: visibilityCheck.distance,
      },
      supersedes: null,
    };

    return event;
  }
}
