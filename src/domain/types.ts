/**
 * Module defining the project's shared domain types and ID prefixes.
 *
 * Defines stable ID types for events, entities, relations, candidates and
 * feedback; memory modes, policy actions, record structures and feature
 * vectors. Shared by the conversation, observation and memory layers.
 *
 * Input: none (type definitions only).
 * Output: TypeScript types used project-wide.
 * Role: single shared definition point of the data model.
 */
export type EventId = `evt_${string}`;
// Stable prefixed ID types (evt_, ent_, rel_, cand_, fb_).
export type EntityId = `ent_${string}`;
export type RelationId = `rel_${string}`;
export type CandidateId = `cand_${string}`;
export type FeedbackId = `fb_${string}`;
// Single shared source of direct approval phrases.
// Used by the candidate extractor, guards and learning module;
// the list in config/agent/memory-policy.json is kept equal to this (checked by tests).
export const DIRECT_APPROVAL_PHRASES = [
  'remember this',
  'remember here',
  'save this',
  'save here',
  'mark this',
] as const;

// Memory methods being compared.
export type MemoryMode = 'M0' | 'M1' | 'M2';
// Allowed policy decisions for a candidate (direct approval is kept separate).
export type PolicyAction = 'ask_confirmation' | 'skip_candidate';
// Training/evaluation dataset splits.
export type DatasetSplit = 'train' | 'development' | 'test';

// Three-dimensional position.
export interface Position { readonly x: number; readonly y: number; readonly z: number }
// Evidence info for a record; inherited by all persistent records.
export interface Evidence {
  readonly evidence_ids: readonly EventId[];
  readonly source: 'bot_observation' | 'player_statement';
  readonly observed_at: string; // ISO 8601 with time zone; validated by the storage schema.
}
// A verified entity record (player, place, resource or chest).
export interface Entity extends Evidence {
  readonly entity_id: EntityId;
  readonly type: 'player' | 'place' | 'resource' | 'chest';
  readonly name: string;
  readonly world_id: string;
  readonly dimension: string;
  readonly position: Position | null;
  readonly status?: 'active' | 'depleted' | 'updated' | undefined;
  readonly updated_at?: string | undefined;
}
// A verified relation between two entities.
export interface Relation extends Evidence {
  readonly relation_id: RelationId;
  readonly from_entity_id: EntityId;
  readonly to_entity_id: EntityId;
  readonly type: 'visited' | 'near' | 'observed_in' | 'deposit_point';
  readonly valid: boolean;
}

// Candidate features fed to the policy model.
export interface CandidateFeatures {
  readonly candidate_type: string;
  readonly explicit_memory_request: boolean;
  readonly player_named_location: boolean;
  readonly task_relevance: boolean;
  readonly contains_resource: boolean;
  readonly contains_chest: boolean;
  readonly novelty: 'high' | 'medium' | 'low';
  readonly similar_record_exists: boolean;
}

// Lifecycle states of a candidate.
export type CandidateStatus = 'pending' | 'approved' | 'rejected' | 'skipped';

// Memory candidate record in the confirmation flow.
export interface MemoryCandidate {
  readonly schema_version: '1.0';
  readonly candidate_id: CandidateId;
  readonly created_from_event_ids: readonly EventId[];
  readonly candidate_type: 'resource_location' | 'named_place' | 'chest_location' | 'player_fact' | string;
  readonly summary: string;
  readonly features: CandidateFeatures;
  readonly policy_action: PolicyAction | 'direct_approve';
  readonly status: CandidateStatus;
  readonly position?: Position | null | undefined;
  readonly proposed_entity?: {
    readonly type: 'player' | 'place' | 'resource' | 'chest';
    readonly name: string;
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position | null;
  } | undefined;
}

// Learning feedback record produced for a candidate.
export interface FeedbackRecord {
  readonly schema_version: '1.0';
  readonly feedback_id: FeedbackId;
  readonly candidate_id: CandidateId;
  readonly policy_version: string;
  readonly split: DatasetSplit;
  readonly importance_label: 'important' | 'unimportant';
  readonly policy_action: PolicyAction;
  readonly simulated_reward: number;
  readonly player_response: 'approved' | 'rejected' | null;
  readonly created_at: string;
}
