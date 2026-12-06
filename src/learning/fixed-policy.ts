// =============================================================================
// fixed-policy.ts
// -----------------------------------------------------------------------------
// This module implements the F0 fixed rule-based baseline policy.
// Inputs: a memory candidate (MemoryCandidate).
// Outputs: an ask_confirmation or skip_candidate action.
// Role in the project: serve as the fixed reference point the learned policy (F1)
// is compared against; decides by rules without learning.
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import { isDirectApproval } from './features.js';

// F0 baseline policy; rule-based decisions only, no learning.
export class FixedPolicy {
  readonly policyVersion = 'F0-fixed-baseline';

  // Evaluates the candidate against fixed rules, defaulting safely to confirmation.
  /**
   * F0 Fixed Rule-Based Policy:
   * 1. Direct approval phrase ("remember this") present -> ask_confirmation
   * 2. Player-named location (player_named_location) -> ask_confirmation
   * 3. Location containing a chest (contains_chest) -> ask_confirmation
   * 4. Task-relevant, high-novelty resource -> ask_confirmation
   * 5. All other ordinary/duplicate cases -> skip_candidate
   */
  decide(candidate: MemoryCandidate): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    const { features } = candidate;

    // A player-named location counts as important.
    if (features.player_named_location) {
      return 'ask_confirmation';
    }

    // A location containing a chest counts as important.
    if (features.contains_chest) {
      return 'ask_confirmation';
    }

    // A task-relevant, novel, previously unseen resource counts as important.
    if (features.task_relevance && features.novelty === 'high' && !features.similar_record_exists) {
      return 'ask_confirmation';
    }

    // All remaining ordinary or duplicate candidates are skipped.
    return 'skip_candidate';
  }
}
