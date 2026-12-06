// =============================================================================
// features.ts
// -----------------------------------------------------------------------------
// This module builds a context key from memory candidate features and
// searches text for direct approval phrases.
// Inputs: text (string) and candidate features (CandidateFeatures).
// Outputs: whether direct approval is present (boolean) and a discrete context key (string).
// Role in the project: provide a shared feature and context representation
// for the fixed policy and the tabular bandit.
// =============================================================================

import { DIRECT_APPROVAL_PHRASES as SHARED_DIRECT_APPROVAL_PHRASES } from '../domain/types.js';
import type { CandidateFeatures } from '../domain/types.js';

// Direct approval phrases come from the shared source in domain/types.ts;
// the candidate extractor and the learning module use the same list.
export const DIRECT_APPROVAL_PHRASES: readonly string[] = SHARED_DIRECT_APPROVAL_PHRASES;

// Searches for the phrase after lowercasing and trimming whitespace.
/**
 * Checks whether the text contains a direct approval phrase.
 */
export function isDirectApproval(
  text: string,
  customPhrases: readonly string[] = DIRECT_APPROVAL_PHRASES,
): boolean {
  const normalized = text.toLowerCase().trim();
  return customPhrases.some((phrase) => normalized.includes(phrase.toLowerCase()));
}

// Builds a stable context key by joining the features with ':'.
/**
 * Extracts a discrete context key from candidate features.
 * The tabular bandit uses this key as an index into the Q table.
 */
export function extractContextKey(features: CandidateFeatures): string {
  const type = features.candidate_type;
  const named = features.player_named_location ? 'named' : 'unnamed';
  const taskRel = features.task_relevance ? 'relevant' : 'irrelevant';
  const chest = features.contains_chest ? 'chest' : 'no_chest';
  const resource = features.contains_resource ? 'resource' : 'no_resource';
  const novelty = features.novelty;
  const sim = features.similar_record_exists ? 'has_sim' : 'no_sim';

  return `${type}:${named}:${taskRel}:${chest}:${resource}:${novelty}:${sim}`;
}
