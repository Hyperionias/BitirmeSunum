// =============================================================================
// inference.ts
// -----------------------------------------------------------------------------
// Bu modul, egitilmis bandit politikasiyla cikarim/test kipinde eylem karari
// uretir; policy.json dosyasini yalnizca salt okunur kullanir.
// Girisler: hafiza adayi (MemoryCandidate) ve yuklu politika durumu.
// Ciktilar: ask_confirmation veya skip_candidate eylemi.
// Projedeki rolu: oyun ici ve test sirasinda politikayi guncellemeden guvenli
// ve acgozlu (greedy) karar vermek.
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import type { BanditPolicyState, PolicyStorageManager } from '../storage/read-only-policy.js';
import { extractContextKey, isDirectApproval } from './features.js';

// Salt okunur cikarim sinifi; politika durumunu yukler ve acgozlu karar verir.
export class PolicyInference {
  private policyState: BanditPolicyState | null = null;

  // Istege bagli depolama yoneticisi ve baslangic durumu ile kurulur.
  constructor(
    private readonly policyStorage?: PolicyStorageManager,
    initialState?: BanditPolicyState,
  ) {
    if (initialState) {
      this.policyState = initialState;
    }
  }

  // Politika durumunu depolamadan yukler; depolama yoksa mevcut durumu kullanir.
  async load(): Promise<BanditPolicyState> {
    if (!this.policyStorage) {
      if (this.policyState) return this.policyState;
      throw new Error('PolicyStorageManager sağlanmadı.');
    }
    this.policyState = await this.policyStorage.loadPolicy();
    return this.policyState;
  }

  // Yuklu politika durumunu dondurur; henuz yuklenmemisse hata firlatir.
  getPolicyState(): BanditPolicyState {
    if (!this.policyState) {
      throw new Error('Politika henüz yüklenmedi. Önce load() çağrılmalıdır.');
    }
    return this.policyState;
  }

  // Yuklu politika ile aday icin karar verir; bilinmeyen baglamda onay sorar.
  /**
   * Çıkarım / Test kipi eylem kararı.
   * GÜVENLİK KURALI: Çıkarım sırasında policy.json asla değiştirilemez veya eğitilemez.
   */
  decide(candidate: MemoryCandidate): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    if (!this.policyState) {
      // Yüklenmemişse güvenlik adına sor
      return 'ask_confirmation';
    }

    const contextKey = extractContextKey(candidate.features);
    const contexts = this.policyState.contexts as Record<
      string,
      { ask_confirmation: number; skip_candidate: number } | undefined
    >;
    const entry = contexts[contextKey];

    if (!entry) {
      // Daha önce görülmemiş bağlamda güvenlik için onay sor
      return 'ask_confirmation';
    }

    if (entry.ask_confirmation > entry.skip_candidate) {
      return 'ask_confirmation';
    } else if (entry.skip_candidate > entry.ask_confirmation) {
      return 'skip_candidate';
    }

    return 'ask_confirmation';
  }
}
