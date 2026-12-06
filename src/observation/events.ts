/**
 * Event templates.
 *
 * This module defines the MemoryEvent interface used to record observation, conversation,
 * confirmation and state-change events in a single consistent representation.
 *
 * Input: none (contains only type definitions).
 * Output: MemoryEvent interface (structure of a verifiable memory event record).
 * Role in the project: the shared event template between the observation and memory layers.
 */
import type { EntityId, EventId, Position, RelationId } from '../domain/types.js';

// Defines the fields of a single verifiable memory event.
export interface MemoryEvent {
  readonly schema_version: '1.0';
  readonly event_id: EventId;
  readonly event_type: 'observation' | 'conversation' | 'confirmation' | 'state_change';
  readonly source: 'bot_observation' | 'player_statement';
  readonly world_id: string;
  readonly dimension: string;
  readonly observed_at: string; // ISO 8601
  readonly position: Position | null;
  readonly summary: string;
  // Evidence supporting the event; observation details such as visibility and distance.
  readonly evidence: {
    readonly block_type?: string | undefined;
    readonly line_of_sight: boolean;
    readonly distance: number;
    readonly target_entity_id?: EntityId | undefined;
    readonly target_relation_id?: RelationId | undefined;
  };
  // ID of the previous event this one supersedes; null if none.
  readonly supersedes: EventId | null;
}
