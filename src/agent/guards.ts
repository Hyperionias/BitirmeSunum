/**
 * guards.ts - Safety checks for agent (LLM) responses.
 *
 * Beyond schema conformance of the model's response, checks:
 *  - visible evidence grounding (evidence_ids),
 *  - authorized player,
 *  - genuine navigation intent,
 *  - allowed memory decisions and confirmation rules.
 *
 * Input: raw model output and GuardCheckContext.
 * Output: GuardCheckResult (allowed, sanitized response, violation list).
 *
 * Role in the project: prevents the bot from running unsafe or fabricated-evidence
 * skill or memory operations.
 */

import type { AppConfig, MemoryMode } from '../config/schema.js';
import { isAuthorizedPlayer } from '../bot/owner.js';
import { DIRECT_APPROVAL_PHRASES, parseExplicitCoordinates } from '../conversation/candidate-extractor.js';
import type { CandidateId, Entity, EntityId, EventId, MemoryCandidate } from '../domain/types.js';
import { agentResponseSchema, type AgentResponse } from '../llm/response-schema.js';

/** Context needed for guard checks while processing a player message. */
export interface GuardCheckContext {
  readonly config: AppConfig;
  readonly memoryMode: MemoryMode;
  readonly playerName: string;
  readonly playerMessage: string;
  readonly retrievedEvidenceIds: ReadonlySet<EventId>;
  readonly approvedEntities: ReadonlyMap<EntityId, Entity>;
  readonly pendingCandidates: ReadonlyMap<CandidateId, MemoryCandidate>;
}

/** Result of the guard check. */
export interface GuardCheckResult {
  readonly allowed: boolean;
  readonly sanitizedResponse?: AgentResponse | undefined;
  readonly violations: readonly string[];
  readonly playerNavigationRequested: boolean;
}

// Patterns indicating the player requested navigation.
const NAVIGATION_INTENT_PATTERNS = [
  /\b(go|goto|go\s+to|navigate|move\s+to|walk\s+to|head\s+to|return\s+to|travel\s+to)\b/i,
  /\b(lead|guide|take|bring|show)\s+(me|us)\b/i,
  /\blead\s+the\s+way\b/i,
] as const;

// Checks whether the message contains navigation intent.
export function hasPlayerNavigationIntent(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return (
    NAVIGATION_INTENT_PATTERNS.some((pattern) => pattern.test(normalized)) ||
    parseExplicitCoordinates(message) !== null
  );
}

// Checks whether the message contains explicit memory approval ("remember this" or explicit coordinates).
export function hasDirectMemoryApproval(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return (
    DIRECT_APPROVAL_PHRASES.some((phrase) => normalized.includes(phrase)) ||
    parseExplicitCoordinates(message) !== null
  );
}

/**
 * Checks not only schema conformance of the model response but also visible
 * evidence grounding, authorized player approval, genuine navigation requests and allowed memory decisions.
 */
export function evaluateAgentGuards(
  rawResponse: unknown,
  context: GuardCheckContext,
): GuardCheckResult {
  const violations: string[] = [];

  if (!isAuthorizedPlayer(context.playerName, context.config)) {
    violations.push(`Unauthorized player ("${context.playerName}") cannot trigger commands or memory operations.`);
  }

  // Validate raw output against the schema; on failure collect violations and reject.
  const parsed = agentResponseSchema.safeParse(rawResponse);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      violations.push(`Schema error (${issue.path.join('.')}): ${issue.message}`);
    }
    return {
      allowed: false,
      violations,
      playerNavigationRequested: false,
    };
  }

  // If the schema is valid, extract the response and navigation intent.
  const response = parsed.data;
  const navigationRequested = hasPlayerNavigationIntent(context.playerMessage);

  // 1. Evidence (evidence_ids) check: fabricated or unretrieved evidence IDs are not allowed.
  for (const rawId of response.evidence_ids) {
    const eid = rawId as EventId;
    if (context.memoryMode === 'M0') {
      violations.push(`Persistent memory evidence ("${eid}") cannot be used in M0 mode.`);
    } else if (!context.retrievedEvidenceIds.has(eid)) {
      violations.push(`Rejected unretrieved or unverified evidence ID: "${eid}".`);
    }
  }

  // 2. Skill and navigation safety checks
  if (response.action === 'go_to') {
    const targetEntityId = response.action_args['target_entity_id'] as EntityId | undefined;
    if (!targetEntityId) {
      violations.push('The go_to skill requires "target_entity_id".');
    } else {
      const entity = context.approvedEntities.get(targetEntityId);
      if (!entity) {
        violations.push(`go_to cannot be called on an unapproved or unknown entity ID ("${targetEntityId}").`);
      } else if (!entity.position) {
        violations.push(`go_to cannot be called on an entity without a verified position ("${targetEntityId}").`);
      }
    }

    if (!navigationRequested) {
      violations.push('The go_to skill cannot run without an explicit navigation request from the real player.');
    }
  }

  if (response.action === 'deposit') {
    const chestEntityId = response.action_args['chest_entity_id'] as EntityId | undefined;
    if (!chestEntityId) {
      violations.push('The deposit skill requires "chest_entity_id".');
    } else {
      const chest = context.approvedEntities.get(chestEntityId);
      if (!chest || chest.type !== 'chest' || !chest.position) {
        violations.push(`deposit cannot be called without a verified chest record ("${chestEntityId}").`);
      }
    }
  }

  // 3. Memory decision (memory_decision) safety checks
  const memDec = response.memory_decision;
  if (memDec.decision !== 'none') {
    if (context.memoryMode === 'M0') {
      violations.push('Persistent memory candidates cannot be processed or approved in M0 mode.');
    }

    const candId = memDec.candidate_id as CandidateId;
    if (!context.pendingCandidates.has(candId)) {
      violations.push(`Unknown memory candidate ID: "${candId}".`);
    }

    if (memDec.decision === 'direct_approve' && !hasDirectMemoryApproval(context.playerMessage)) {
      violations.push('direct_approve cannot be decided without an explicit "remember this"-style direct player command.');
    }
  }

  if (violations.length > 0) {
    return {
      allowed: false,
      violations,
      playerNavigationRequested: navigationRequested,
    };
  }

  return {
    allowed: true,
    sanitizedResponse: response,
    violations: [],
    playerNavigationRequested: navigationRequested,
  };
}
