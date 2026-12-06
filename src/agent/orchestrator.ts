/**
 * orchestrator.ts - CompanionOrchestrator: the bot's main turn flow.
 *
 * Receives a player message and handles, in order: stop/approve/reject commands,
 * memory candidate extraction, M0/M1/M2 memory retrieval, the model response,
 * guard checks and allowed skill execution.
 *
 * Input: player name, message and position; plus config, world, skill
 * executor and model adapter dependencies.
 * Output: OrchestratorTurnResult (status, reply, skill result, retrieved evidence).
 *
 * Role in the project: hub tying together observation, memory, model and skill layers.
 */

import { placeKindOf } from '../memory/place-kind.js';
import type { AppConfig, MemoryMode } from '../config/schema.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../bot/owner.js';
import { BotLifecycleManager } from '../bot/lifecycle.js';
import { extractMemoryCandidate, type ExtractionContext } from '../conversation/candidate-extractor.js';
import { ConfirmationManager } from '../conversation/confirmation.js';
import { RecentMessages } from '../conversation/recent-messages.js';
import type {
  CandidateId,
  Entity,
  EntityId,
  EventId,
  MemoryCandidate,
  PolicyAction,
  Position,
  Relation,
} from '../domain/types.js';
import { FixedPolicy } from '../learning/fixed-policy.js';
import { PolicyInference } from '../learning/inference.js';
import type { AgentResponse } from '../llm/response-schema.js';
import { GraphStore } from '../memory/graph/graph-store.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS } from '../memory/retrieval/budget.js';
import { buildM0RetrievalContext } from '../memory/retrieval/m0.js';
import { retrieveM1Entities } from '../memory/retrieval/m1-vector.js';
import { retrieveM2Graph } from '../memory/retrieval/m2-graph.js';
import { MemoryStoreManager } from '../memory/updates.js';
import type { BlockObservationCandidate } from '../observation/observer.js';
import { WorldObserver } from '../observation/observer.js';
import type { SkillExecutor, SkillResult, SkillWorldAdapter } from '../skills/contracts.js';
import { evaluateAgentGuards } from './guards.js';

/** Adapter producing the model response; embedText is optional. */
export interface OrchestratorModelAdapter {
  generateResponse: (input: {
    readonly memoryMode: MemoryMode;
    readonly playerMessage: string;
    readonly recentConversationPrompt: string;
    readonly memoryRetrievalPrompt: string;
    readonly retrievedEvidenceIds: readonly EventId[];
    readonly candidate?: MemoryCandidate | undefined;
    readonly suggestedPolicyAction?: PolicyAction | 'direct_approve' | undefined;
  }) => Promise<unknown>;
  embedText?: ((text: string) => Promise<Float32Array>) | undefined;
}

/** Dependencies the orchestrator needs for setup. */
export interface CompanionOrchestratorDependencies {
  readonly config: AppConfig;
  readonly world: SkillWorldAdapter;
  readonly skillExecutor: SkillExecutor;
  readonly model: OrchestratorModelAdapter;
  readonly memoryStore?: MemoryStoreManager | undefined;
  readonly initialSnapshot?: {
    readonly entities: readonly Entity[];
    readonly relations: readonly Relation[];
    readonly embeddings?: ReadonlyMap<string, Float32Array> | undefined;
  } | undefined;
  readonly policyMode?: 'F0' | 'F1' | undefined;
  readonly policyInference?: PolicyInference | undefined;
  // Optional LLM candidate detector; returns undefined on failure (keyword extractor is used then).
  readonly candidateDetector?:
    | ((message: string, context: ExtractionContext) => Promise<MemoryCandidate | null | undefined>)
    | undefined;
}

/** Result of a player turn. */
export interface OrchestratorTurnResult {
  readonly status: 'executed' | 'confirmation_handled' | 'guard_rejected' | 'stopped';
  readonly reply: string;
  readonly response?: AgentResponse | undefined;
  readonly skillResult?: SkillResult | undefined;
  readonly retrievedEvidenceIds: readonly EventId[];
  readonly retrievedTokens: number;
  readonly candidate?: MemoryCandidate | undefined;
  readonly guardViolations?: readonly string[] | undefined;
}

// Default vector used when no embedding model is available.
function defaultZeroEmbedding(): Float32Array {
  return new Float32Array([1, 0, 0, 0]);
}

/** Main class combining observation, memory, model and skills. */
export class CompanionOrchestrator {
  private readonly config: AppConfig;
  private readonly world: SkillWorldAdapter;
  private readonly skillExecutor: SkillExecutor;
  private readonly model: OrchestratorModelAdapter;
  private readonly candidateDetector: CompanionOrchestratorDependencies['candidateDetector'];
  private readonly memoryStore: MemoryStoreManager | undefined;
  private readonly lifecycle: BotLifecycleManager;
  private readonly observer: WorldObserver;
  private readonly recentMessages: RecentMessages;
  private readonly confirmations: ConfirmationManager;
  private readonly fixedPolicy: FixedPolicy;
  private readonly policyInference: PolicyInference | undefined;
  private readonly policyMode: 'F0' | 'F1';

  private entities: Entity[];
  private relations: Relation[];
  private readonly embeddings = new Map<string, Float32Array>();
  private readonly activeCandidates = new Map<CandidateId, MemoryCandidate>();

  // Assigns dependencies and creates subcomponents.
  constructor(deps: CompanionOrchestratorDependencies) {
    this.config = deps.config;
    this.world = deps.world;
    this.skillExecutor = deps.skillExecutor;
    this.model = deps.model;
    this.candidateDetector = deps.candidateDetector;
    this.memoryStore = deps.memoryStore;
    this.lifecycle = new BotLifecycleManager(deps.config);
    this.observer = new WorldObserver(deps.world, deps.config.observation.max_distance_blocks);
    this.recentMessages = new RecentMessages(6);
    this.confirmations = new ConfirmationManager(deps.config);
    this.fixedPolicy = new FixedPolicy();
    this.policyInference = deps.policyInference;
    this.policyMode = deps.policyMode ?? 'F0';

    this.entities = deps.initialSnapshot ? [...deps.initialSnapshot.entities] : [];
    this.relations = deps.initialSnapshot ? [...deps.initialSnapshot.relations] : [];
    if (deps.initialSnapshot?.embeddings) {
      for (const [k, v] of deps.initialSnapshot.embeddings.entries()) {
        this.embeddings.set(k, v);
      }
    }
  }

  // Feeds block observation candidates to the observer and records new events.
  public async observeWorld(candidates: readonly BlockObservationCandidate[]): Promise<number> {
    let recorded = 0;
    for (const block of candidates) {
      const evt = this.observer.observeBlock(block);
      if (evt) {
        recorded += 1;
        if (this.memoryStore) {
          await this.memoryStore.appendEvent(evt);
        }
      }
    }
    return recorded;
  }

  // Returns a read-only map of approved entities by ID.
  public getApprovedEntitiesMap(): ReadonlyMap<EntityId, Entity> {
    const map = new Map<EntityId, Entity>();
    for (const ent of this.entities) {
      map.set(ent.entity_id, ent);
    }
    return map;
  }

  // Returns all approved entities.
  public getApprovedEntities(): readonly Entity[] {
    return this.entities;
  }

  // Returns all approved graph relations.
  public getApprovedRelations(): readonly Relation[] {
    return this.relations;
  }

  // Returns the recent conversation window.
  public getRecentMessages(): readonly string[] {
    return this.recentMessages.getRecentMessages();
  }

  // Returns the formatted recent conversation text.
  public getRecentConversationText(): string {
    return this.recentMessages.formatForPrompt();
  }

  // Returns a read-only view of the entity embeddings map.
  public getEmbeddings(): ReadonlyMap<string, Float32Array> {
    return this.embeddings;
  }

  // Receives a player message and runs the full turn flow.
  public async handlePlayerMessage(
    playerName: string,
    messageText: string,
    playerPosition?: Position,
  ): Promise<OrchestratorTurnResult> {
    if (!isAuthorizedPlayer(playerName, this.config)) {
      throw new UnauthorizedPlayerError(`Message from unauthorized player ("${playerName}") rejected.`);
    }

    let trimmed = messageText.trim();
    const memoryMode = this.config.memory_mode;

    // 1. Priority "stop" check: immediately halts movement and pending tasks.
    if (/^(stop|wait|cancel|halt)$/i.test(trimmed)) {
      this.lifecycle.cancelActiveSkill('Player issued a stop command.');
      await this.skillExecutor.stop();
      this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
      const stopReply = 'Understood, I stopped all movement and tasks.';
      this.recentMessages.addMessage({ sender: 'bot', text: stopReply });
      return {
        status: 'stopped',
        reply: stopReply,
        retrievedEvidenceIds: [],
        retrievedTokens: 0,
      };
    }

    // 2. Approve / reject reply check for a pending memory candidate
    // If a command arrives with the approval, the reply is prefixed with it.
    let confirmationPrefix: string | undefined;
    // After yes/no, the original message that triggered the question is executed as a command.
    let skipCandidateExtraction = false;
    const originalCommandOf = (candidate: MemoryCandidate): string | undefined => {
      const text = candidate.summary.trim();
      // Only imperative requests are re-run as commands; statements ("found us a cave") are not.
      return /^(please\s+)?(can you|could you|would you|go|lead|take|bring|make|craft|build|put|get|give|open|close|come|follow|mine|dig|kill|attack|cook|smelt|eat|sleep|place|show|guide|collect|chop|wear|equip|drop|walk|run|look|help)\b/i.test(text)
        ? text
        : undefined;
    };
    let preAddedPlayerEntry: ReturnType<RecentMessages['addMessage']> | undefined;
    if (memoryMode !== 'M0' && this.confirmations.hasPending()) {
      const confResult = this.confirmations.handlePlayerResponse(playerName, trimmed);
      if (confResult.status === 'approved' && confResult.candidate) {
        preAddedPlayerEntry = this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
        if (this.memoryStore && confResult.event) {
          await this.memoryStore.appendEvent(confResult.event);
        }
        await this.commitCandidateToMemory(confResult.candidate);
        if (this.memoryStore && confResult.feedback) {
          await this.memoryStore.appendFeedback(confResult.feedback);
        }
        this.recentMessages.addMessage({ sender: 'bot', text: confResult.message });
        const deferred = confResult.residualText ?? originalCommandOf(confResult.candidate);
        if (!deferred) {
          return {
            status: 'confirmation_handled',
            reply: confResult.message,
            retrievedEvidenceIds: [],
            retrievedTokens: 0,
            candidate: confResult.candidate,
          };
        }
        skipCandidateExtraction = confResult.residualText === undefined;
        // The same message also has a real command ("ok follow me"): approval is handled, the command is not swallowed.
        confirmationPrefix = confResult.message;
        trimmed = deferred;
      } else if (confResult.status === 'rejected' && confResult.candidate) {
        preAddedPlayerEntry = this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
        this.activeCandidates.delete(confResult.candidate.candidate_id);
        if (this.memoryStore) {
          await this.memoryStore.appendCandidate(confResult.candidate);
          if (confResult.feedback) {
            await this.memoryStore.appendFeedback(confResult.feedback);
          }
        }
        this.recentMessages.addMessage({ sender: 'bot', text: confResult.message });
        const deferred = confResult.residualText ?? originalCommandOf(confResult.candidate);
        if (!deferred) {
          return {
            status: 'confirmation_handled',
            reply: confResult.message,
            retrievedEvidenceIds: [],
            retrievedTokens: 0,
            candidate: confResult.candidate,
          };
        }
        skipCandidateExtraction = confResult.residualText === undefined;
        confirmationPrefix = confResult.message;
        trimmed = deferred;
      }
    }

    // 3. Add the message to the last-6 conversation window
    // Not re-added if already added during the confirmation step.
    const msgEntry = preAddedPlayerEntry ?? this.recentMessages.addMessage({
      sender: 'player',
      text: trimmed,
      position: playerPosition,
    });

    // 4. Memory candidate extraction and policy decision (M1 / M2 modes only)
    let extractedCandidate: MemoryCandidate | undefined;
    let suggestedPolicyAction: PolicyAction | 'direct_approve' | undefined;

    if (memoryMode !== 'M0' && !skipCandidateExtraction) {
      const botState = this.world.getBotState();
      const extractionContext: ExtractionContext = {
        eventId: msgEntry.event_id,
        position: playerPosition ?? botState.position,
        worldId: botState.world_id,
        dimension: botState.dimension,
        existingEntityNames: this.entities.map((e) => e.name),
      };
      // The LLM detector reads the whole sentence; the keyword extractor is the deterministic fallback.
      let rawCandidate: MemoryCandidate | null | undefined = this.candidateDetector
        ? await this.candidateDetector(trimmed, extractionContext)
        : undefined;
      if (rawCandidate === undefined) {
        rawCandidate = extractMemoryCandidate(trimmed, extractionContext);
      }

      if (rawCandidate) {
        if (rawCandidate.policy_action === 'direct_approve') {
          suggestedPolicyAction = 'direct_approve';
          const approved = this.confirmations.registerDirectApproved(rawCandidate);
          extractedCandidate = approved;
          this.activeCandidates.set(approved.candidate_id, approved);
          await this.commitCandidateToMemory(approved);
        } else {
          const policyDecision: PolicyAction =
            this.policyMode === 'F1' && this.policyInference
              ? this.policyInference.decide(rawCandidate)
              : this.fixedPolicy.decide(rawCandidate);
          suggestedPolicyAction = policyDecision;
          extractedCandidate = {
            ...rawCandidate,
            policy_action: policyDecision,
            status: policyDecision === 'skip_candidate' ? 'skipped' : 'pending',
          };
          this.activeCandidates.set(extractedCandidate.candidate_id, extractedCandidate);

          if (policyDecision === 'ask_confirmation') {
            this.confirmations.requestConfirmation(extractedCandidate);
          } else if (this.memoryStore) {
            await this.memoryStore.appendCandidate(extractedCandidate);
          }
        }
      }
    }

    // 5. Memory retrieval (M0 / M1 / M2) - shared 700 token budget
    const botState = this.world.getBotState();
    const m0Context = buildM0RetrievalContext(botState, this.recentMessages);

    let memoryRetrievalPrompt = 'M0 mode: persistent memory disabled.';
    let retrievedEvidenceIds: readonly EventId[] = [];
    let retrievedTokens = 0;

    if (memoryMode === 'M1' || memoryMode === 'M2') {
      const queryEmb = this.model.embedText
        ? await this.model.embedText(trimmed)
        : defaultZeroEmbedding();

      if (memoryMode === 'M1') {
        const m1 = retrieveM1Entities(
          queryEmb,
          this.entities,
          this.embeddings,
          DEFAULT_MEMORY_BUDGET_TOKENS,
        );
        memoryRetrievalPrompt = m1.formattedPrompt;
        retrievedEvidenceIds = m1.evidenceIds;
        retrievedTokens = m1.totalTokens;
      } else {
        const graph = new GraphStore(this.entities, this.relations);
        const m2 = retrieveM2Graph(
          queryEmb,
          graph,
          this.embeddings,
          3,
          2,
          DEFAULT_MEMORY_BUDGET_TOKENS,
        );
        memoryRetrievalPrompt = m2.formattedPrompt;
        retrievedEvidenceIds = m2.evidenceIds;
        retrievedTokens = m2.totalTokens;
      }
    }

    // 6. Model response generation and guard checks
    const rawModelOutput = await this.model.generateResponse({
      memoryMode,
      playerMessage: trimmed,
      recentConversationPrompt: m0Context.formattedRecentPrompt,
      memoryRetrievalPrompt,
      retrievedEvidenceIds,
      candidate: extractedCandidate,
      suggestedPolicyAction,
    });

    const guardCheck = evaluateAgentGuards(rawModelOutput, {
      config: this.config,
      memoryMode,
      playerName,
      playerMessage: trimmed,
      retrievedEvidenceIds: new Set(retrievedEvidenceIds),
      approvedEntities: this.getApprovedEntitiesMap(),
      pendingCandidates: this.activeCandidates,
    });

    if (!guardCheck.allowed || !guardCheck.sanitizedResponse) {
      const fallbackReply = "There is not enough verified evidence or player approval for this action; I don't know.";
      this.recentMessages.addMessage({ sender: 'bot', text: fallbackReply });
      return {
        status: 'guard_rejected',
        reply: confirmationPrefix ? `${confirmationPrefix} ${fallbackReply}` : fallbackReply,
        retrievedEvidenceIds,
        retrievedTokens,
        candidate: extractedCandidate,
        guardViolations: guardCheck.violations,
      };
    }

    const validResponse = guardCheck.sanitizedResponse;

    // 7. Allowed skill execution
    let skillResult: SkillResult | undefined;
    if (validResponse.action !== 'none') {
      const baseContext = this.lifecycle.createSkillContext(this.config.skills.timeout_ms, true);
      try {
        skillResult = await this.skillExecutor.execute(validResponse, {
          ...baseContext,
          player_navigation_requested: guardCheck.playerNavigationRequested,
          max_replans: this.config.skills.max_replans,
        });
      } finally {
        // Always dispose the skill context so no timer is left dangling.
        this.lifecycle.disposeSkillContext(baseContext.signal);
      }
    }

    this.recentMessages.addMessage({ sender: 'bot', text: validResponse.reply });

    return {
      status: 'executed',
      reply: confirmationPrefix ? `${confirmationPrefix} ${validResponse.reply}` : validResponse.reply,
      response: validResponse,
      skillResult,
      retrievedEvidenceIds,
      retrievedTokens,
      candidate: extractedCandidate,
    };
  }

  // Updates an entity's temporal status (e.g. 'depleted' when re-observed empty) in memory and on disk.
  async markEntityStatus(
    entityId: EntityId,
    status: 'active' | 'depleted' | 'updated',
    evidenceEventId: EventId,
  ): Promise<Entity | null> {
    const idx = this.entities.findIndex((e) => e.entity_id === entityId);
    if (idx === -1) return null;
    const existing = this.entities[idx]!;
    const mergedEvidence = existing.evidence_ids.includes(evidenceEventId)
      ? existing.evidence_ids
      : [...existing.evidence_ids, evidenceEventId];
    const updated: Entity = {
      ...existing,
      status,
      updated_at: new Date().toISOString(),
      evidence_ids: mergedEvidence,
    };
    this.entities[idx] = updated;
    if (this.memoryStore) {
      await this.memoryStore.updateEntityStatus(entityId, status, evidenceEventId);
    }
    return updated;
  }

  // Removes approved entities ("all" or one ent_ ID) with their relations and embeddings; returns removed names.
  async forgetEntities(target: string | readonly EntityId[]): Promise<string[]> {
    const ids = new Set<string>(
      target === 'all'
        ? this.entities.map((e) => e.entity_id)
        : typeof target === 'string'
          ? [target]
          : target,
    );
    const removed = this.entities.filter((e) => ids.has(e.entity_id));
    if (removed.length === 0) return [];
    this.entities = this.entities.filter((e) => !ids.has(e.entity_id));
    this.relations = this.relations.filter((r) => !ids.has(r.from_entity_id) && !ids.has(r.to_entity_id));
    for (const id of ids) this.embeddings.delete(id as EntityId);
    if (this.memoryStore) {
      await this.memoryStore.saveEntities(this.entities);
      await this.memoryStore.saveRelations(this.relations);
    }
    return removed.map((e) => e.name);
  }

  private async commitCandidateToMemory(candidate: MemoryCandidate): Promise<Entity> {
    // A newly approved place of the same kind (e.g. a new "house") replaces the old record instead of duplicating it.
    const newKind = placeKindOf(candidate.proposed_entity?.name ?? candidate.summary);
    const newType = candidate.proposed_entity?.type;
    if (newKind && newType) {
      const superseded = this.entities
        .filter((e) => e.type === newType && placeKindOf(e.name) === newKind)
        .map((e) => e.entity_id);
      if (superseded.length > 0) await this.forgetEntities(superseded);
    }
    const pos = candidate.position ?? candidate.proposed_entity?.position ?? null;
    const worldId = candidate.proposed_entity?.world_id ?? 'world_main';
    const dimension = candidate.proposed_entity?.dimension ?? 'overworld';

    // Creates graph relations with existing entities within 32 blocks in the same world and dimension.
    const relatedEntities: {
      targetEntityId: EntityId;
      relationType: 'visited' | 'near' | 'observed_in' | 'deposit_point';
    }[] = [];

    if (pos) {
      for (const existing of this.entities) {
        if (existing.world_id === worldId && existing.dimension === dimension && existing.position) {
          const dx = existing.position.x - pos.x;
          const dy = existing.position.y - pos.y;
          const dz = existing.position.z - pos.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist <= 32) {
            const relType =
              candidate.candidate_type === 'chest_location' || existing.type === 'chest'
                ? 'deposit_point'
                : 'near';
            relatedEntities.push({ targetEntityId: existing.entity_id, relationType: relType });
          }
        }
      }
    }

    if (this.memoryStore) {
      const committed = await this.memoryStore.commitApprovedCandidate(candidate, relatedEntities);
      this.entities.push(committed.entity);
      this.relations.push(...committed.relations);
      if (this.model.embedText) {
        try {
          const emb = await this.model.embedText(`${committed.entity.type} ${committed.entity.name}`);
          this.embeddings.set(committed.entity.entity_id, emb);
          await this.memoryStore.saveEmbeddingsCache(this.embeddings);
        } catch {
          // Embedding errors do not break the memory record.
        }
      }
      return committed.entity;
    }

    // Without a memory store, creates a local entity directly.
    const entity: Entity = {
      entity_id: `ent_${candidate.candidate_id.replace(/^cand_/, '')}` as EntityId,
      type:
        candidate.proposed_entity?.type ??
        (candidate.candidate_type === 'chest_location'
          ? 'chest'
          : candidate.candidate_type === 'resource_location'
            ? 'resource'
            : 'place'),
      name: candidate.proposed_entity?.name ?? candidate.summary,
      world_id: worldId,
      dimension,
      position: pos,
      evidence_ids: candidate.created_from_event_ids,
      source: 'player_statement',
      observed_at: new Date().toISOString(),
    };
    this.entities.push(entity);
    if (this.model.embedText) {
      try {
        const emb = await this.model.embedText(`${entity.type} ${entity.name}`);
        this.embeddings.set(entity.entity_id, emb);
      } catch {
        // Embedding errors do not break the memory record.
      }
    }
    return entity;
  }
}
