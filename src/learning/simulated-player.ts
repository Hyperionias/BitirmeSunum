// =============================================================================
// simulated-player.ts
// -----------------------------------------------------------------------------
// Bu modul, gercek oyuncu geri bildirimi olmadan egitim ve degerlendirme icin
// simule edilmis geri bildirim uretir.
// Girisler: hafiza adayi, secilen eylem, onem etiketi, bolum ve politika surumu.
// Ciktilar: odul tablosuna gore uretilmis bir FeedbackRecord.
// Projedeki rolu: bandit egitimine denetimli (supervised) benzeri odul sinyali
// saglamak; gercek oyuncuya ihtiyac duymadan politika ogrenmeyi mumkun kilar.
// =============================================================================

import { randomUUID } from 'node:crypto';
import type {
  CandidateId,
  DatasetSplit,
  FeedbackId,
  FeedbackRecord,
  MemoryCandidate,
  PolicyAction,
} from '../domain/types.js';

// Onem ve eylem kombinasyonuna gore verilecek simule odulleri tanimlar.
export interface RewardTable {
  readonly important_and_asked: number;
  readonly important_and_skipped: number;
  readonly unimportant_and_skipped: number;
  readonly unimportant_and_asked: number;
}

// Varsayilan odul tablosu: onemliyi sormak odullendirilir, gereksiz sormak hafif cezalanir.
export const DEFAULT_REWARD_TABLE: RewardTable = {
  important_and_asked: 1.0,
  important_and_skipped: -1.0,
  unimportant_and_skipped: 0.5,
  unimportant_and_asked: -0.25,
};

// Odul tablosuna gore sahte oyuncu geri bildirimi ureten sinif.
export class SimulatedPlayer {
  constructor(private readonly rewardTable: RewardTable = DEFAULT_REWARD_TABLE) {}

  // Onem etiketine ve secilen eyleme gore odul ve oyuncu yanitini belirler.
  /**
   * Hafiza adayi ve politikanin sectigi eyleme gore simule edilmis geri bildirim uretir.
   */
  evaluateCandidate(
    candidate: MemoryCandidate,
    action: PolicyAction,
    importanceLabel: 'important' | 'unimportant',
    split: DatasetSplit,
    policyVersion: string,
  ): FeedbackRecord {
    let simulatedReward: number;
    let playerResponse: 'approved' | 'rejected' | null;

    // Onemli aday: sormak onay ve +1, atlamak -1 uretir.
    if (importanceLabel === 'important') {
      if (action === 'ask_confirmation') {
        simulatedReward = this.rewardTable.important_and_asked;
        playerResponse = 'approved';
      } else {
        simulatedReward = this.rewardTable.important_and_skipped;
        playerResponse = null;
      }
    } else {
      // Onemsiz aday: atlamak +0.5, sormak red ve -0.25 uretir.
      if (action === 'skip_candidate') {
        simulatedReward = this.rewardTable.unimportant_and_skipped;
        playerResponse = null;
      } else {
        simulatedReward = this.rewardTable.unimportant_and_asked;
        playerResponse = 'rejected';
      }
    }

    // Benzersiz fb_ kimligiyle simule geri bildirim kaydi olusturur.
    const feedbackRecord: FeedbackRecord = {
      schema_version: '1.0',
      feedback_id: `fb_${randomUUID()}` as FeedbackId,
      candidate_id: candidate.candidate_id,
      policy_version: policyVersion,
      split,
      importance_label: importanceLabel,
      policy_action: action,
      simulated_reward: simulatedReward,
      player_response: playerResponse,
      created_at: new Date().toISOString(),
    };

    return feedbackRecord;
  }
}
