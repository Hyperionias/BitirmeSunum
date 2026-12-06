/**
 * Module managing the memory candidate confirmation flow.
 *
 * Holds pending candidates, interprets the player's yes/no reply and
 * produces event and feedback records for approved/rejected candidates.
 * Rejects unauthorized players.
 *
 * Input: memory candidate, player name and player reply message.
 * Output: ConfirmationResult (status, message, candidate, event, feedback).
 * Role: prevents persistent locations from being written without player approval.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/schema.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../bot/owner.js';
import type { CandidateId, EntityId, FeedbackId, FeedbackRecord, MemoryCandidate } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';

// A candidate held while awaiting confirmation.
export interface PendingConfirmation {
  readonly candidate: MemoryCandidate;
  readonly promptMessage: string;
  readonly createdAt: string;
  // Request time (ms) and number of unresolved player turns; for TTL checks.
  readonly createdAtMs: number;
  unresolvedTurns: number;
}

// Lifetime settings for pending confirmations.
export interface ConfirmationOptions {
  // How long a request stays valid (ms). Default 60 s.
  readonly ttlMs?: number;
  // Max player turns not interpretable as approve/reject. Default 2.
  readonly maxUnresolvedTurns?: number;
  // Clock source for testability.
  readonly now?: () => number;
}

// Possible outcome states of a confirmation flow.
export type ConfirmationStatus = 'approved' | 'rejected' | 'pending' | 'ignored';

// Result returned after resolving the player's reply.
export interface ConfirmationResult {
  readonly status: ConfirmationStatus;
  readonly message: string;
  readonly candidate?: MemoryCandidate | undefined;
  readonly event?: MemoryEvent | undefined;
  readonly feedback?: FeedbackRecord | undefined;
  // Command text remaining after removing approve/reject phrases and filler words.
  // If non-empty, the caller should also process this command in the same turn.
  readonly residualText?: string | undefined;
}

// Filler words ignored when computing the residual command text.
const FILLER_WORDS = new Set([
  'please', 'it', 'this', 'that', 'then', 'thanks',
  'okay', 'yeah', 'yep', 'and',
]);

// Phrases counted as a positive reply.
const POSITIVE_RESPONSES = [
  'yes',
  'ok',
  'confirm',
  'sure',
  'save',
] as const;

// Phrases counted as a negative reply.
const NEGATIVE_RESPONSES = [
  'no',
  'cancel',
] as const;

// Manages pending and approved candidates.
export class ConfirmationManager {
  private readonly pendingCandidates = new Map<CandidateId, PendingConfirmation>();
  private readonly approvedCandidateIds = new Set<CandidateId>();

  // Stores the config; used for player authorization checks.
  private readonly ttlMs: number;
  private readonly maxUnresolvedTurns: number;
  private readonly now: () => number;

  constructor(private readonly config: AppConfig, options: ConfirmationOptions = {}) {
    this.ttlMs = options.ttlMs ?? 60_000;
    this.maxUnresolvedTurns = options.maxUnresolvedTurns ?? 2;
    this.now = options.now ?? (() => Date.now());
  }

  // Silently drops expired pending candidates; returns the dropped ones.
  expireStale(): MemoryCandidate[] {
    const nowMs = this.now();
    const expired: MemoryCandidate[] = [];
    for (const [id, pending] of this.pendingCandidates) {
      if (nowMs - pending.createdAtMs > this.ttlMs || pending.unresolvedTurns >= this.maxUnresolvedTurns) {
        this.pendingCandidates.delete(id);
        expired.push(pending.candidate);
      }
    }
    return expired;
  }

  // Adds a candidate to the pending list and produces the prompt for the player.
  requestConfirmation(candidate: MemoryCandidate): PendingConfirmation {
    const promptMessage = `Should I save this location to memory: "${candidate.summary}"? (yes / no)`;
    const pending: PendingConfirmation = {
      candidate: { ...candidate, status: 'pending' },
      promptMessage,
      createdAt: new Date(this.now()).toISOString(),
      createdAtMs: this.now(),
      unresolvedTurns: 0,
    };

    this.pendingCandidates.set(candidate.candidate_id, pending);
    return pending;
  }

  // Is any candidate awaiting confirmation?
  hasPending(): boolean {
    this.expireStale();
    return this.pendingCandidates.size > 0;
  }

  // Returns the pending candidate by ID.
  getPending(candidateId: CandidateId): PendingConfirmation | undefined {
    return this.pendingCandidates.get(candidateId);
  }

  // Returns all pending candidates.
  getAllPending(): readonly PendingConfirmation[] {
    return Array.from(this.pendingCandidates.values());
  }

  // Resolves the player's reply and produces the result.
  handlePlayerResponse(
    playerName: string,
    messageText: string,
    candidateId?: CandidateId,
  ): ConfirmationResult {
    // Only the authorized player may use the confirmation mechanism.
    if (!isAuthorizedPlayer(playerName, this.config)) {
      throw new UnauthorizedPlayerError(`Unauthorized player "${playerName}" cannot trigger the confirmation mechanism.`);
    }

    // Expired requests must not capture new messages.
    this.expireStale();

    // Pick the given ID, or the latest pending candidate otherwise.
    let targetPending: PendingConfirmation | undefined;
    if (candidateId) {
      targetPending = this.pendingCandidates.get(candidateId);
    } else {
      const all = Array.from(this.pendingCandidates.values());
      targetPending = all[all.length - 1];
    }

    // With no pending candidate the reply is ignored.
    if (!targetPending) {
      return {
        status: 'ignored',
        message: 'No active memory candidate is awaiting confirmation.',
      };
    }

    // Replaces punctuation with spaces and splits into words.
    const cleaned = messageText.toLowerCase().replace(/[.,!?;:]/g, ' ').trim();
    const words = cleaned.split(/\s+/);
    const isPositive = POSITIVE_RESPONSES.some(r => words.includes(r) || cleaned === r || cleaned.startsWith(r + ' '));
    const isNegative = NEGATIVE_RESPONSES.some(r => words.includes(r) || cleaned === r || cleaned.startsWith(r + ' '));
    // Text other than approve/reject and filler words is the actual command in the same message.
    const responseWords = new Set<string>([...POSITIVE_RESPONSES, ...NEGATIVE_RESPONSES]);
    const residualWords = messageText
      .replace(/[.,!?;:]/g, ' ')
      .split(/\s+/)
      .filter(w => w && !responseWords.has(w.toLowerCase()) && !FILLER_WORDS.has(w.toLowerCase()));
    const residualText = residualWords.length > 0 ? residualWords.join(' ') : undefined;

    // Generate the record timestamp once.
    const nowIso = new Date().toISOString();
    const candidate = targetPending.candidate;

    // Positive reply: approve the candidate, produce event and feedback records.
    if (isPositive) {
      this.pendingCandidates.delete(candidate.candidate_id);
      this.approvedCandidateIds.add(candidate.candidate_id);

      const approvedCandidate: MemoryCandidate = {
        ...candidate,
        status: 'approved',
      };

      const event: MemoryEvent = {
        schema_version: '1.0',
        event_id: `evt_${randomUUID()}`,
        event_type: 'confirmation',
        source: 'player_statement',
        world_id: candidate.proposed_entity?.world_id ?? 'world_main',
        dimension: candidate.proposed_entity?.dimension ?? 'overworld',
        observed_at: nowIso,
        position: candidate.position ?? null,
        summary: `Player approved memory candidate: ${candidate.summary}`,
        evidence: {
          line_of_sight: true,
          distance: 0,
        },
        supersedes: null,
      };

      const feedback: FeedbackRecord = {
        schema_version: '1.0',
        feedback_id: `fb_${randomUUID()}`,
        candidate_id: candidate.candidate_id,
        policy_version: '0.1.0',
        split: 'train',
        importance_label: 'important',
        policy_action: 'ask_confirmation',
        simulated_reward: 1.0,
        player_response: 'approved',
        created_at: nowIso,
      };

      return {
        status: 'approved',
        message: `Memory candidate approved and prepared for persistence: ${candidate.summary}`,
        candidate: approvedCandidate,
        event,
        feedback,
        residualText,
      };
    }

    // Negative reply: reject the candidate and produce a feedback record.
    if (isNegative) {
      this.pendingCandidates.delete(candidate.candidate_id);

      const rejectedCandidate: MemoryCandidate = {
        ...candidate,
        status: 'rejected',
      };

      const feedback: FeedbackRecord = {
        schema_version: '1.0',
        feedback_id: `fb_${randomUUID()}`,
        candidate_id: candidate.candidate_id,
        policy_version: '0.1.0',
        split: 'train',
        importance_label: 'unimportant',
        policy_action: 'ask_confirmation',
        simulated_reward: -0.25,
        player_response: 'rejected',
        created_at: nowIso,
      };

      return {
        status: 'rejected',
        message: `Memory candidate rejected by the player: ${candidate.summary}`,
        candidate: rejectedCandidate,
        feedback,
        residualText,
      };
    }

    // Reply unresolved; turn counter increments, candidate dropped past the limit.
    targetPending.unresolvedTurns += 1;
    if (targetPending.unresolvedTurns >= this.maxUnresolvedTurns) {
      this.pendingCandidates.delete(candidate.candidate_id);
    }
    return {
      status: 'pending',
      message: 'Player reply could not be interpreted as approval or rejection; awaiting confirmation.',
      candidate,
    };
  }

  // Registers a directly approved candidate as approved.
  registerDirectApproved(candidate: MemoryCandidate): MemoryCandidate {
    const approved: MemoryCandidate = {
      ...candidate,
      policy_action: 'direct_approve',
      status: 'approved',
    };
    this.approvedCandidateIds.add(approved.candidate_id);
    return approved;
  }

  // Was the candidate approved before?
  isCandidateApproved(candidateId: CandidateId): boolean {
    return this.approvedCandidateIds.has(candidateId);
  }

  // Is the target entity among approved entities (go_to permission)?
  canExecuteGoTo(targetEntityId: EntityId, approvedEntities: ReadonlyMap<string, { entity_id: EntityId }>): boolean {
    return approvedEntities.has(targetEntityId);
  }

  // Clears all pending and approved candidates.
  clear(): void {
    this.pendingCandidates.clear();
    this.approvedCandidateIds.clear();
  }
}
