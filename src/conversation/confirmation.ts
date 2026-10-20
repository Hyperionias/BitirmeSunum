/**
 * Hafiza adayi onay akisini yoneten modul.
 *
 * Bekleyen adaylari tutar, oyuncunun evet/hayir yanitini yorumlar ve
 * onaylanan/reddedilen adaylar icin olay ile geri bildirim kayitlari
 * uretir. Yetkisiz oyuncu erisimini reddeder.
 *
 * Giris: hafiza adayi, oyuncu adi ve oyuncu yanit mesaji.
 * Cikis: ConfirmationResult (durum, mesaj, aday, olay, geri bildirim).
 * Rol: oyuncu onayi olmadan kalici konum yazilmasini engeller.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/schema.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../bot/owner.js';
import type { CandidateId, EntityId, FeedbackId, FeedbackRecord, MemoryCandidate } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';

// Onay bekleyen bir adayin bekletilen hali.
export interface PendingConfirmation {
  readonly candidate: MemoryCandidate;
  readonly promptMessage: string;
  readonly createdAt: string;
}

// Bir onay akisinin olasi sonuc durumlari.
export type ConfirmationStatus = 'approved' | 'rejected' | 'pending' | 'ignored';

// Oyuncu yanitinin cozumlenmesinden sonra dondurulen sonuc.
export interface ConfirmationResult {
  readonly status: ConfirmationStatus;
  readonly message: string;
  readonly candidate?: MemoryCandidate | undefined;
  readonly event?: MemoryEvent | undefined;
  readonly feedback?: FeedbackRecord | undefined;
}

// Olumlu yanit sayilan ifadeler.
const POSITIVE_RESPONSES = [
  'evet',
  'onay',
  'onaylıyorum',
  'kaydet',
  'tamam',
  'hatırla',
  'yes',
  'ok',
  'kabul',
] as const;

// Olumsuz yanit sayilan ifadeler.
const NEGATIVE_RESPONSES = [
  'hayır',
  'iptal',
  'reddet',
  'kaydetme',
  'vazgeç',
  'no',
  'cancel',
  'istemiyorum',
] as const;

// Bekleyen ve onaylanan adaylari yoneten sinif.
export class ConfirmationManager {
  private readonly pendingCandidates = new Map<CandidateId, PendingConfirmation>();
  private readonly approvedCandidateIds = new Set<CandidateId>();

  // Yapilandirmayi saklar; oyuncu yetki kontrolu icin kullanilir.
  constructor(private readonly config: AppConfig) {}

  // Bir adayi onay bekleyen listeye ekler ve oyuncuya sorulacak istemi uretir.
  requestConfirmation(candidate: MemoryCandidate): PendingConfirmation {
    const promptMessage = `Bu konumu hafızama kaydedeyim mi: "${candidate.summary}"? (evet / hayır)`;
    const pending: PendingConfirmation = {
      candidate: { ...candidate, status: 'pending' },
      promptMessage,
      createdAt: new Date().toISOString(),
    };

    this.pendingCandidates.set(candidate.candidate_id, pending);
    return pending;
  }

  // Onay bekleyen aday var mi?
  hasPending(): boolean {
    return this.pendingCandidates.size > 0;
  }

  // Kimlige gore bekleyen adayi doner.
  getPending(candidateId: CandidateId): PendingConfirmation | undefined {
    return this.pendingCandidates.get(candidateId);
  }

  // Tum bekleyen adaylari doner.
  getAllPending(): readonly PendingConfirmation[] {
    return Array.from(this.pendingCandidates.values());
  }

  // Oyuncu yanitini cozumler ve uygun sonucu uretir.
  handlePlayerResponse(
    playerName: string,
    messageText: string,
    candidateId?: CandidateId,
  ): ConfirmationResult {
    // Sadece yetkili oyuncu onay mekanizmasini kullanabilir.
    if (!isAuthorizedPlayer(playerName, this.config)) {
      throw new UnauthorizedPlayerError(`Yetkisiz oyuncu "${playerName}" onay mekanizmasını tetikleyemez.`);
    }

    // Belirtilen kimligi ya da yoksa son bekleyen adayi sec.
    let targetPending: PendingConfirmation | undefined;
    if (candidateId) {
      targetPending = this.pendingCandidates.get(candidateId);
    } else {
      const all = Array.from(this.pendingCandidates.values());
      targetPending = all[all.length - 1];
    }

    // Bekleyen aday yoksa yanit yok sayilir.
    if (!targetPending) {
      return {
        status: 'ignored',
        message: 'Onay bekleyen aktif hafıza adayı bulunmuyor.',
      };
    }

    // Noktalama isaretlerini bosluga cevirip kelimelere ayirir.
    const cleaned = messageText.toLowerCase().replace(/[.,!?;:]/g, ' ').trim();
    const words = cleaned.split(/\s+/);
    const isPositive = POSITIVE_RESPONSES.some(r => words.includes(r) || cleaned === r || cleaned.startsWith(r + ' '));
    const isNegative = NEGATIVE_RESPONSES.some(r => words.includes(r) || cleaned === r || cleaned.startsWith(r + ' '));

    // Kayitlarin zaman damgasini bir kez uret.
    const nowIso = new Date().toISOString();
    const candidate = targetPending.candidate;

    // Olumlu yanit: adayi onayla, olay ve geri bildirim kaydi uret.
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
        summary: `Oyuncu hafıza adayını onayladı: ${candidate.summary}`,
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
        message: `Hafıza adayı onaylandı ve kalıcı kayda hazırlandı: ${candidate.summary}`,
        candidate: approvedCandidate,
        event,
        feedback,
      };
    }

    // Olumsuz yanit: adayi reddet ve geri bildirim kaydi uret.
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
        message: `Hafıza adayı oyuncu tarafından reddedildi: ${candidate.summary}`,
        candidate: rejectedCandidate,
        feedback,
      };
    }

    // Yanit cozumlenemedi; aday beklemeye devam eder.
    return {
      status: 'pending',
      message: 'Oyuncu yanıtı onay veya ret olarak yorumlanamadı; onay bekleniyor.',
      candidate,
    };
  }

  // Dogrudan onayli bir adayi onaylanmis olarak kaydeder.
  registerDirectApproved(candidate: MemoryCandidate): MemoryCandidate {
    const approved: MemoryCandidate = {
      ...candidate,
      policy_action: 'direct_approve',
      status: 'approved',
    };
    this.approvedCandidateIds.add(approved.candidate_id);
    return approved;
  }

  // Aday daha once onaylandi mi?
  isCandidateApproved(candidateId: CandidateId): boolean {
    return this.approvedCandidateIds.has(candidateId);
  }

  // Hedef varlik onayli varliklar arasinda mi (go_to izni)?
  canExecuteGoTo(targetEntityId: EntityId, approvedEntities: ReadonlyMap<string, { entity_id: EntityId }>): boolean {
    return approvedEntities.has(targetEntityId);
  }

  // Tum bekleyen ve onaylanan adaylari temizler.
  clear(): void {
    this.pendingCandidates.clear();
    this.approvedCandidateIds.clear();
  }
}
