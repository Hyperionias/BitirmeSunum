// =============================================================================
// train.ts
// -----------------------------------------------------------------------------
// Bu modul, tablosal baglamsal banditin egitim dongusunu yurutur ve egitilmis
// politikayi diske kaydeder.
// Girisler: egitim ve gelistirme adaylari, depolama yoneticisi ve egitim secenekleri.
// Ciktilar: egitilmis politika durumu, bandit nesnesi, son epsilon ve gelistirme puani.
// Projedeki rolu: F1 politikasini uretmek; test verisi sizintisini engellemek ve
// politikayi yalnizca egitim kipinde kaydetmek.
// =============================================================================

import type { PolicyStorageManager, BanditPolicyState } from '../storage/read-only-policy.js';
import { ContextualBandit, DEFAULT_BANDIT_PARAMS, type BanditHyperparameters } from './contextual-bandit.js';
import type { LabeledCandidate } from './datasets.js';
import { SimulatedPlayer } from './simulated-player.js';

// Egitim ciktisini ozetler: politika, bandit, son epsilon ve gelistirme puani.
export interface TrainingResult {
  readonly trainedPolicy: BanditPolicyState;
  readonly bandit: ContextualBandit;
  readonly finalEpsilon: number;
  readonly developmentScore: number;
}

// Egitim dongusunu yapilandiran istege bagli secenekler.
export interface TrainingOptions {
  readonly episodes?: number;
  readonly hyperparameters?: Partial<BanditHyperparameters>;
  readonly policyVersion?: string;
}

// Egitim dongusunu yurutur, gelistirme puanini hesaplar ve politikayi kaydeder.
/**
 * Tabular contextual bandit icin egitim dongusunu yurutur ve politikayi kaydeder.
 * GUVENLIK KURALI: Test verisi asla egitime veya parametre ayarina dahil edilemez.
 */
export async function trainBanditPolicy(
  trainingData: readonly LabeledCandidate[],
  developmentData: readonly LabeledCandidate[],
  policyStorage: PolicyStorageManager,
  options: TrainingOptions = {},
): Promise<TrainingResult> {
  // 1. Guvenlik Denetimi: Test verisi sizintisini engelle
  const hasTestLeakage = trainingData.some((d) => d.split === 'test') || developmentData.some((d) => d.split === 'test');
  if (hasTestLeakage) {
    throw new Error('GÜVENLİK İHLALİ: Test verisi eğitim veya geliştirme kümesine dahil edilemez!');
  }

  const episodes = options.episodes ?? 10;
  const policyVersion = options.policyVersion ?? '0.1.0-trained';
  const bandit = new ContextualBandit(options.hyperparameters);
  const player = new SimulatedPlayer();

  // 2. Egitim Dongusu
  for (let ep = 0; ep < episodes; ep++) {
    for (const item of trainingData) {
      const action = bandit.selectAction(item.candidate, true);
      const feedback = player.evaluateCandidate(
        item.candidate,
        action,
        item.importance_label,
        'train',
        policyVersion,
      );
      bandit.update(item.candidate, action, feedback.simulated_reward);
      bandit.decayEpsilon();
    }
  }

  // 3. Gelistirme (Validation) Kumesinde Acgozlu Degerlendirme
  let totalDevReward = 0;
  for (const item of developmentData) {
    const action = bandit.selectAction(item.candidate, false); // Kesif kapali (acgozlu)
    const feedback = player.evaluateCandidate(
      item.candidate,
      action,
      item.importance_label,
      'development',
      policyVersion,
    );
    totalDevReward += feedback.simulated_reward;
  }
  // Gelistirme verisi yoksa puan sifir kabul edilir.
  const avgDevScore = developmentData.length > 0 ? totalDevReward / developmentData.length : 0;

  // 4. Politika Durumunu Hazirla ve SADECE Egitim Kipinde Kaydet
  const trainedPolicyState: BanditPolicyState = {
    schema_version: '1.0',
    policy_version: policyVersion,
    algorithm: 'tabular_contextual_bandit',
    selection: 'epsilon_greedy',
    random_seed: options.hyperparameters?.random_seed ?? DEFAULT_BANDIT_PARAMS.random_seed,
    trained: true,
    frozen: false,
    trained_at: new Date().toISOString(),
    training_examples: trainingData.length,
    development_examples: developmentData.length,
    reward_table_version: '0.1.0',
    contexts: bandit.exportContexts() as unknown as Record<string, unknown>,
  };

  await policyStorage.savePolicy(trainedPolicyState, 'training');

  return {
    trainedPolicy: trainedPolicyState,
    bandit,
    finalEpsilon: bandit.getEpsilon(),
    developmentScore: avgDevScore,
  };
}
