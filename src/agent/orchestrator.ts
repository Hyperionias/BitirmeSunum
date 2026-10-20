/**
 * orchestrator.ts - CompanionOrchestrator: botun ana tur akisi.
 *
 * Oyuncu mesajini alir; dur/onay/ret komutlarini, hafiza adayi cikarimini,
 * M0/M1/M2 hafiza getirmeyi, model yanitini, guard denetimini ve izinli beceri
 * yurutmesini sirayla yonetir.
 *
 * Girdi: oyuncu adi, mesaj ve konum; ayrica yapilandirma, dunya, beceri
 * yurutucu ve model adaptoru bagimliliklari.
 * Cikti: OrchestratorTurnResult (durum, yanit, beceri sonucu, getirilen kanitlar).
 *
 * Projedeki rolu: gozlem, hafiza, model ve beceri katmanlarini birlestiren merkez.
 */

import type { AppConfig, MemoryMode } from '../config/schema.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../bot/owner.js';
import { BotLifecycleManager } from '../bot/lifecycle.js';
import { extractMemoryCandidate } from '../conversation/candidate-extractor.js';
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

/** Model yanitini ureten adaptor; embedText istege baglidir. */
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

/** Orchestrator'un kurulum icin gereksindigi bagimliliklar. */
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
}

/** Bir oyuncu turunun sonucu. */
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

// Embedding modeli yoksa kullanilan varsayilan (sifir) vektor.
function defaultZeroEmbedding(): Float32Array {
  return new Float32Array([1, 0, 0, 0]);
}

/** Gozlem, hafiza, model ve beceriyi birlestiren ana sinif. */
export class CompanionOrchestrator {
  private readonly config: AppConfig;
  private readonly world: SkillWorldAdapter;
  private readonly skillExecutor: SkillExecutor;
  private readonly model: OrchestratorModelAdapter;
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

  // Bagimliliklari atar ve alt bilesenleri olusturur.
  constructor(deps: CompanionOrchestratorDependencies) {
    this.config = deps.config;
    this.world = deps.world;
    this.skillExecutor = deps.skillExecutor;
    this.model = deps.model;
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

  // Blok gozlem adaylarini gozlemciye isler ve yeni olaylari kaydeder.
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

  // Onaylanmis varliklari kimlige gore esleyen salt okunur harita dondurur.
  public getApprovedEntitiesMap(): ReadonlyMap<EntityId, Entity> {
    const map = new Map<EntityId, Entity>();
    for (const ent of this.entities) {
      map.set(ent.entity_id, ent);
    }
    return map;
  }

  // Son konusma penceresini dondurur.
  public getRecentMessages(): readonly string[] {
    return this.recentMessages.getRecentMessages();
  }

  // Oyuncu mesajini alir ve tam tur akisini yurutur.
  public async handlePlayerMessage(
    playerName: string,
    messageText: string,
    playerPosition?: Position,
  ): Promise<OrchestratorTurnResult> {
    if (!isAuthorizedPlayer(playerName, this.config)) {
      throw new UnauthorizedPlayerError(`Yetkisiz oyuncu ("${playerName}") mesajı reddedildi.`);
    }

    const trimmed = messageText.trim();
    const memoryMode = this.config.memory_mode;

    // 1. Öncelikli "stop" kontrolü: Hareketi ve bekleyen görevleri derhal durdurur.
    if (/^(dur|stop|iptal et|bekle)$/i.test(trimmed)) {
      this.lifecycle.cancelActiveSkill('Oyuncu durdurma komutu verdi.');
      await this.skillExecutor.stop();
      this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
      const stopReply = 'Anlaşıldı, tüm hareket ve görevleri durdurdum.';
      this.recentMessages.addMessage({ sender: 'bot', text: stopReply });
      return {
        status: 'stopped',
        reply: stopReply,
        retrievedEvidenceIds: [],
        retrievedTokens: 0,
      };
    }

    // 2. Bekleyen hafıza adayı için onay / ret yanıtı kontrolü
    if (memoryMode !== 'M0' && this.confirmations.hasPending()) {
      const confResult = this.confirmations.handlePlayerResponse(playerName, trimmed);
      if (confResult.status === 'approved' && confResult.candidate) {
        this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
        await this.commitCandidateToMemory(confResult.candidate);
        if (this.memoryStore && confResult.feedback) {
          await this.memoryStore.appendFeedback(confResult.feedback);
        }
        this.recentMessages.addMessage({ sender: 'bot', text: confResult.message });
        return {
          status: 'confirmation_handled',
          reply: confResult.message,
          retrievedEvidenceIds: [],
          retrievedTokens: 0,
          candidate: confResult.candidate,
        };
      }
      if (confResult.status === 'rejected' && confResult.candidate) {
        this.recentMessages.addMessage({ sender: 'player', text: trimmed, position: playerPosition });
        this.activeCandidates.delete(confResult.candidate.candidate_id);
        if (this.memoryStore) {
          await this.memoryStore.appendCandidate(confResult.candidate);
          if (confResult.feedback) {
            await this.memoryStore.appendFeedback(confResult.feedback);
          }
        }
        this.recentMessages.addMessage({ sender: 'bot', text: confResult.message });
        return {
          status: 'confirmation_handled',
          reply: confResult.message,
          retrievedEvidenceIds: [],
          retrievedTokens: 0,
          candidate: confResult.candidate,
        };
      }
    }

    // 3. Mesajı son 6 konuşma penceresine ekle
    const msgEntry = this.recentMessages.addMessage({
      sender: 'player',
      text: trimmed,
      position: playerPosition,
    });

    // 4. Hafıza adayı çıkarımı ve politika kararı (yalnızca M1 / M2 kiplerinde)
    let extractedCandidate: MemoryCandidate | undefined;
    let suggestedPolicyAction: PolicyAction | 'direct_approve' | undefined;

    if (memoryMode !== 'M0') {
      const botState = this.world.getBotState();
      const rawCandidate = extractMemoryCandidate(trimmed, {
        eventId: msgEntry.event_id,
        position: playerPosition ?? botState.position,
        worldId: botState.world_id,
        dimension: botState.dimension,
        existingEntityNames: this.entities.map((e) => e.name),
      });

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

    // 5. Hafıza getirme (M0 / M1 / M2) - Ortak 700 token bütçesi
    const botState = this.world.getBotState();
    const m0Context = buildM0RetrievalContext(botState, this.recentMessages);

    let memoryRetrievalPrompt = 'M0 kipi: Kalıcı hafıza kapalı.';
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

    // 6. Model yanıtı üretimi ve Guard kontrolleri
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
      const fallbackReply = 'Bu işlem için yeterli doğrulanmış kanıt veya oyuncu onayı bulunmuyor; bilmiyorum.';
      this.recentMessages.addMessage({ sender: 'bot', text: fallbackReply });
      return {
        status: 'guard_rejected',
        reply: fallbackReply,
        retrievedEvidenceIds,
        retrievedTokens,
        candidate: extractedCandidate,
        guardViolations: guardCheck.violations,
      };
    }

    const validResponse = guardCheck.sanitizedResponse;

    // 7. İzinli beceri yürütmesi
    let skillResult: SkillResult | undefined;
    if (validResponse.action !== 'none') {
      const baseContext = this.lifecycle.createSkillContext(this.config.skills.timeout_ms, true);
      skillResult = await this.skillExecutor.execute(validResponse, {
        ...baseContext,
        player_navigation_requested: guardCheck.playerNavigationRequested,
        max_replans: this.config.skills.max_replans,
      });
    }

    this.recentMessages.addMessage({ sender: 'bot', text: validResponse.reply });

    return {
      status: 'executed',
      reply: validResponse.reply,
      response: validResponse,
      skillResult,
      retrievedEvidenceIds,
      retrievedTokens,
      candidate: extractedCandidate,
    };
  }

  // Onaylanan adayi hafizaya yazar ve varlik/iliski listelerini gunceller.
  private async commitCandidateToMemory(candidate: MemoryCandidate): Promise<Entity> {
    if (this.memoryStore) {
      const committed = await this.memoryStore.commitApprovedCandidate(candidate);
      this.entities.push(committed.entity);
      this.relations.push(...committed.relations);
      return committed.entity;
    }

    // Hafiza deposu yoksa dogrudan yerel varlik olusturur.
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
      world_id: candidate.proposed_entity?.world_id ?? 'world_main',
      dimension: candidate.proposed_entity?.dimension ?? 'overworld',
      position: candidate.position ?? candidate.proposed_entity?.position ?? null,
      evidence_ids: candidate.created_from_event_ids,
      source: 'player_statement',
      observed_at: new Date().toISOString(),
    };
    this.entities.push(entity);
    return entity;
  }
}
