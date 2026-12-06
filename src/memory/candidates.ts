/**
 * Type and interface definitions for memory candidates.
 *
 * This module defines the data shapes of memory candidates extracted from
 * observations and conversations (entity and relation candidates). It also
 * contains the CandidateExtractor interface implemented by extracting components.
 *
 * Input: none directly; only declares types and interfaces.
 * Output: EntityCandidateData, RelationCandidateData and CandidateExtractor.
 * Role in the project: provides the shared type contract for memory candidates.
 */
import type { AppConfig, MemoryMode } from '../config/schema.js';
import type { CandidateId, EntityId, EventId, MemoryCandidate, Position, RelationId } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';

/**
 * Represents a not-yet-approved entity candidate extracted from an observation or conversation.
 */
export interface EntityCandidateData {
  readonly entity_id: EntityId;
  readonly type: 'player' | 'place' | 'resource' | 'chest';
  readonly name: string;
  readonly world_id: string;
  readonly dimension: string;
  readonly position: Position | null;
  readonly evidence_ids: readonly EventId[];
}

/**
 * Represents a relation candidate between two entities; a draft record before approval.
 */
export interface RelationCandidateData {
  readonly relation_id: RelationId;
  readonly from_entity_id: EntityId;
  readonly to_entity_id: EntityId;
  readonly type: 'visited' | 'near' | 'observed_in' | 'deposit_point';
  readonly valid: boolean;
  readonly evidence_ids: readonly EventId[];
}

/**
 * Interface of the component that extracts memory candidates from observations and conversations.
 */
export interface CandidateExtractor {
  // Extracts memory candidates from observation events.
  extractCandidatesFromObservation(
    events: readonly MemoryEvent[],
    memoryMode: MemoryMode,
    config: AppConfig,
  ): Promise<readonly MemoryCandidate[]>;

  // Extracts memory candidates from a single conversation message.
  extractCandidatesFromConversation(
    message: string,
    memoryMode: MemoryMode,
    config: AppConfig,
  ): Promise<readonly MemoryCandidate[]>;
}
