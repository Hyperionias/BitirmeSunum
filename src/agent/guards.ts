/**
 * guards.ts - Ajan (LLM) yaniti icin guvenlik denetimleri.
 *
 * Modelin urettigi yanitin semaya uymasinin otesinde sunlari denetler:
 *  - gorunur kanit dayanagi (evidence_ids) dogrulamasi,
 *  - yetkili oyuncu kontrolu,
 *  - gercek gitme (navigasyon) niyeti,
 *  - izinli hafiza kararlari ve onay kurallari.
 *
 * Girdi: ham model cikisi ve GuardCheckContext.
 * Cikti: GuardCheckResult (izin verildi mi, temizlenmis yanit, ihlal listesi).
 *
 * Projedeki rolu: botun guvensiz veya uydurma dayanakli beceri ya da hafiza
 * islemlerini calistirmasini engeller.
 */

import type { AppConfig, MemoryMode } from '../config/schema.js';
import { isAuthorizedPlayer } from '../bot/owner.js';
import { DIRECT_APPROVAL_PHRASES } from '../conversation/candidate-extractor.js';
import type { CandidateId, Entity, EntityId, EventId, MemoryCandidate } from '../domain/types.js';
import { agentResponseSchema, type AgentResponse } from '../llm/response-schema.js';

/** Oyuncu mesaji islenirken guard denetimi icin gereken baglam. */
export interface GuardCheckContext {
  readonly config: AppConfig;
  readonly memoryMode: MemoryMode;
  readonly playerName: string;
  readonly playerMessage: string;
  readonly retrievedEvidenceIds: ReadonlySet<EventId>;
  readonly approvedEntities: ReadonlyMap<EntityId, Entity>;
  readonly pendingCandidates: ReadonlyMap<CandidateId, MemoryCandidate>;
}

/** Guard denetiminin sonucu. */
export interface GuardCheckResult {
  readonly allowed: boolean;
  readonly sanitizedResponse?: AgentResponse | undefined;
  readonly violations: readonly string[];
  readonly playerNavigationRequested: boolean;
}

// Oyuncunun navigasyon (gitme) istedigini isaretleyen kaliplar.
const NAVIGATION_INTENT_PATTERNS = [
  /\b(git|gidelim|götür|ilerle|yürü|dön|ulaş)\b/i,
  /\b(go\s+to|navigate|move\s+to|walk\s+to)\b/i,
] as const;

// Mesajda navigasyon niyeti var mi diye bakar.
export function hasPlayerNavigationIntent(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return NAVIGATION_INTENT_PATTERNS.some((pattern) => pattern.test(normalized));
}

// Mesajda acik hafiza onayi ("bunu hatirla" benzeri) var mi diye bakar.
export function hasDirectMemoryApproval(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return DIRECT_APPROVAL_PHRASES.some((phrase) => normalized.includes(phrase));
}

/**
 * Model yanitinin yalnizca semaya uymasini degil; gorunur kanit dayanagini,
 * yetkili oyuncu onayini, gercek gitme istegini ve izinli hafiza kararlarini denetler.
 */
export function evaluateAgentGuards(
  rawResponse: unknown,
  context: GuardCheckContext,
): GuardCheckResult {
  const violations: string[] = [];

  if (!isAuthorizedPlayer(context.playerName, context.config)) {
    violations.push(`Yetkisiz oyuncu ("${context.playerName}") komut veya hafıza işlemi tetikleyemez.`);
  }

  // Ham ciktiyi semaya gore dogrula; uymazsa ihlalleri topla ve reddet.
  const parsed = agentResponseSchema.safeParse(rawResponse);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      violations.push(`Şema hatası (${issue.path.join('.')}): ${issue.message}`);
    }
    return {
      allowed: false,
      violations,
      playerNavigationRequested: false,
    };
  }

  // Sema gecerli ise yanit ve navigasyon niyetini ayristir.
  const response = parsed.data;
  const navigationRequested = hasPlayerNavigationIntent(context.playerMessage);

  // 1. Dayanak (evidence_ids) dogrulamasi: Uydurma veya getirilmemis kanit kimligi kullanilamaz.
  for (const rawId of response.evidence_ids) {
    const eid = rawId as EventId;
    if (context.memoryMode === 'M0') {
      violations.push(`M0 kipinde kalıcı hafıza dayanağı ("${eid}") kullanılamaz.`);
    } else if (!context.retrievedEvidenceIds.has(eid)) {
      violations.push(`Getirilmeyen veya doğrulanmamış dayanak kimliği reddedildi: "${eid}".`);
    }
  }

  // 2. Beceri ve navigasyon guvenlik denetimleri
  if (response.action === 'go_to') {
    const targetEntityId = response.action_args['target_entity_id'] as EntityId | undefined;
    if (!targetEntityId) {
      violations.push('go_to becerisi için "target_entity_id" zorunludur.');
    } else {
      const entity = context.approvedEntities.get(targetEntityId);
      if (!entity) {
        violations.push(`Onaylanmamış veya bilinmeyen varlık kimliğine ("${targetEntityId}") go_to çağrılamaz.`);
      } else if (!entity.position) {
        violations.push(`Konumu doğrulanmamış varlığa ("${targetEntityId}") go_to çağrılamaz.`);
      }
    }

    if (!navigationRequested) {
      violations.push('Gerçek oyuncunun açık gitme isteği olmadan go_to becerisi çalıştırılamaz.');
    }
  }

  if (response.action === 'deposit') {
    const chestEntityId = response.action_args['chest_entity_id'] as EntityId | undefined;
    if (!chestEntityId) {
      violations.push('deposit becerisi için "chest_entity_id" zorunludur.');
    } else {
      const chest = context.approvedEntities.get(chestEntityId);
      if (!chest || chest.type !== 'chest' || !chest.position) {
        violations.push(`Doğrulanmış bir sandık kaydı ("${chestEntityId}") olmadan deposit çağrılamaz.`);
      }
    }
  }

  // 3. Hafiza karari (memory_decision) guvenlik denetimleri
  const memDec = response.memory_decision;
  if (memDec.decision !== 'none') {
    if (context.memoryMode === 'M0') {
      violations.push('M0 kipinde kalıcı hafıza adayı işlenemez veya onaylanamaz.');
    }

    const candId = memDec.candidate_id as CandidateId;
    if (!context.pendingCandidates.has(candId)) {
      violations.push(`Bilinmeyen hafıza adayı kimliği: "${candId}".`);
    }

    if (memDec.decision === 'direct_approve' && !hasDirectMemoryApproval(context.playerMessage)) {
      violations.push('Açık "bunu hatırla" benzeri doğrudan oyuncu komutu olmadan direct_approve kararı verilemez.');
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
