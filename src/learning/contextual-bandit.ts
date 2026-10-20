// =============================================================================
// contextual-bandit.ts
// -----------------------------------------------------------------------------
// Bu modul, F1 ogrenilmis hafiza politikasi icin tablosal baglamsal bant
// (contextual bandit) sinifini ve yardimci yapilari icerir.
// Girisler: hafiza adayi (MemoryCandidate) ve adayin ozellikleri.
// Ciktilar: secilen eylem (PolicyAction), guncellenmis Q degerleri ve
// disa aktarilabilir baglam tablosu (contexts).
// Projedeki rolu: oyuncu geri bildiriminden odul alarak hangi hafiza adayinda
// onay istenecegini (ask_confirmation) veya atlanacagini (skip_candidate)
// ogrenmek.
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import { extractContextKey, isDirectApproval } from './features.js';

// Bant hiperparametrelerini tanimlar: epsilon programi ve rastgele tohum.
export interface BanditHyperparameters {
  readonly epsilon_start: number;
  readonly epsilon_min: number;
  readonly epsilon_decay: number;
  readonly random_seed: number;
}

// Varsayilan bant hiperparametreleri; tekrarlanabilirlik icin sabit tohum.
export const DEFAULT_BANDIT_PARAMS: BanditHyperparameters = {
  epsilon_start: 0.3,
  epsilon_min: 0.05,
  epsilon_decay: 0.95,
  random_seed: 22011645,
};

// Bir baglam icin her eylemin Q degerini ve secim sayaclarini tutar.
export interface ContextQValues {
  ask_confirmation: number;
  skip_candidate: number;
  counts: {
    ask_confirmation: number;
    skip_candidate: number;
  };
}

// Tekrarlanabilir rastgelelik icin dogrusal kongruens ureteci (LCG).
/**
 * Tekrarlanabilir deneyler için deterministik LCG PRNG
 */
export class DeterministicRandom {
  private state: number;

  constructor(seed: number) {
    this.state = (seed ^ 0x5deece66d) >>> 0;
  }

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 4294967296;
  }
}

// F1 tablosal baglamsal bant: baglam anahtariyla ayrilan bir Q tablosu kullanir.
export class ContextualBandit {
  readonly policyVersion = 'F1-tabular-bandit';
  private epsilon: number;
  private readonly params: BanditHyperparameters;
  private readonly prng: DeterministicRandom;
  private readonly table = new Map<string, ContextQValues>();

  constructor(
    params: Partial<BanditHyperparameters> = {},
    initialContexts?: Record<string, ContextQValues>,
  ) {
    this.params = { ...DEFAULT_BANDIT_PARAMS, ...params };
    this.epsilon = this.params.epsilon_start;
    this.prng = new DeterministicRandom(this.params.random_seed);

    if (initialContexts) {
      for (const [key, val] of Object.entries(initialContexts)) {
        this.table.set(key, {
          ask_confirmation: val.ask_confirmation,
          skip_candidate: val.skip_candidate,
          counts: { ...val.counts },
        });
      }
    }
  }

  // Su anki epsilon (kesif orani) degerini dondurur.
  getEpsilon(): number {
    return this.epsilon;
  }

  // Verilen baglam anahtari icin Q tablosu girdisini getirir; yoksa olusturur.
  private getOrCreateContext(contextKey: string): ContextQValues {
    let entry = this.table.get(contextKey);
    if (!entry) {
      entry = {
        ask_confirmation: 0.0,
        skip_candidate: 0.0,
        counts: {
          ask_confirmation: 0,
          skip_candidate: 0,
        },
      };
      this.table.set(contextKey, entry);
    }
    return entry;
  }

  // Aday icin eylem secer; dogrudan onay varsa onay, aksi halde epsilon-greedy.
  /**
   * Epsilon-greedy eylem seçimi.
   * explore: false olduğunda tamamen açgözlü (greedy) seçim yapar (test/çıkarım kipi).
   */
  selectAction(candidate: MemoryCandidate, explore = true): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    const contextKey = extractContextKey(candidate.features);
    const entry = this.getOrCreateContext(contextKey);

    if (explore && this.prng.next() < this.epsilon) {
      return this.prng.next() < 0.5 ? 'ask_confirmation' : 'skip_candidate';
    }

    if (entry.ask_confirmation > entry.skip_candidate) {
      return 'ask_confirmation';
    } else if (entry.skip_candidate > entry.ask_confirmation) {
      return 'skip_candidate';
    } else {
      // Başlangıçta eşitlik durumunda bilgi güvenliği için onay sor
      return 'ask_confirmation';
    }
  }

  // Secilen eylem icin Q degerini artimsal ortalama ile gunceller.
  /**
   * Q değerini artımsal ortalama ile günceller:
   * Q(c, a) <- Q(c, a) + (1 / N(c, a)) * (reward - Q(c, a))
   */
  update(candidate: MemoryCandidate, action: PolicyAction, reward: number): void {
    const contextKey = extractContextKey(candidate.features);
    const entry = this.getOrCreateContext(contextKey);

    entry.counts[action] += 1;
    const n = entry.counts[action];
    entry[action] += (1 / n) * (reward - entry[action]);
  }

  // Epsilon degerini minimum sinira kadar ussel olarak azaltir.
  decayEpsilon(): void {
    this.epsilon = Math.max(this.params.epsilon_min, this.epsilon * this.params.epsilon_decay);
  }

  // Q tablosunu serilestirilebilir bir kayda donusturup dondurur.
  exportContexts(): Record<string, ContextQValues> {
    const result: Record<string, ContextQValues> = {};
    for (const [k, v] of this.table.entries()) {
      result[k] = {
        ask_confirmation: v.ask_confirmation,
        skip_candidate: v.skip_candidate,
        counts: { ...v.counts },
      };
    }
    return result;
  }
}
