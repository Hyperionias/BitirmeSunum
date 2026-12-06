/**
 * Memory candidate validation logic.
 *
 * This module contains the CandidateValidator class, which checks whether a memory
 * candidate is valid before it is written to persistent memory. M0 mode,
 * ID format, evidence events and player approval are checked here.
 *
 * Input: AppConfig, MemoryMode and MemoryCandidate values.
 * Output: CandidateValidationResult (valid / invalid + reason).
 * Role in the project: prevents unapproved or under-evidenced candidates from leaking into memory.
 */
import type { AppConfig, MemoryMode } from '../config/schema.js';
import type { MemoryCandidate } from '../domain/types.js';

/**
 * Carries the result of a candidate validation: whether valid and, if not, why.
 */
export interface CandidateValidationResult {
  readonly valid: boolean;
  readonly reason?: string | undefined;
}

/**
 * Class that validates memory candidates according to the configuration.
 */
export class CandidateValidator {
  constructor(private readonly config: AppConfig) {}

  // Validates a single candidate; rejects with a reason at the first invalid condition.
  validateCandidate(candidate: MemoryCandidate, memoryMode: MemoryMode): CandidateValidationResult {
    // Persistent memory writes are fully disabled in M0 mode.
    if (memoryMode === 'M0') {
      return { valid: false, reason: 'Persistent memory writes are disabled in M0 mode.' };
    }

    // Candidate ID must start with cand_ and be non-empty.
    if (!candidate.candidate_id || !candidate.candidate_id.startsWith('cand_')) {
      return { valid: false, reason: 'Invalid or missing candidate_id (cand_ prefix required).' };
    }

    // The candidate must have at least one evidence event ID (evidence_id).
    if (!Array.isArray(candidate.created_from_event_ids) || candidate.created_from_event_ids.length === 0) {
      return { valid: false, reason: 'The candidate must have at least one evidence event ID (evidence_id).' };
    }

    for (const evtId of candidate.created_from_event_ids) {
      // Each evidence ID must start with evt_.
      if (!evtId.startsWith('evt_')) {
        return { valid: false, reason: `Invalid evidence ID format: ${evtId}` };
      }
    }

    // An unapproved candidate cannot carry a persistent position.
    if (candidate.proposed_entity?.position && candidate.status !== 'approved') {
      return { valid: false, reason: 'A persistent position cannot be written without player approval.' };
    }

    // All rules passed; the candidate is accepted as valid.
    return { valid: true };
  }

  // Returns only the valid candidates from the given list.
  validateCandidates(
    candidates: readonly MemoryCandidate[],
    memoryMode: MemoryMode,
  ): readonly MemoryCandidate[] {
    return candidates.filter(c => this.validateCandidate(c, memoryMode).valid);
  }
}
