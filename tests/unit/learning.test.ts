/**
 * learning.test.ts - Etkilesimli ogrenme ve baglamsal bandit birim testleri.
 *
 * Bu dosya src/learning/ altindaki modulleri test eder:
 *   - Baglam anahtari cikarimi ve dogrudan onay tespiti (features.ts).
 *   - Simule edilmis oyuncu odul matrisi (simulated-player.ts).
 *   - F0 sabit kuralli temel politika (fixed-policy.ts).
 *   - F1 Tabular Contextual Bandit algoritmasi (contextual-bandit.ts).
 *   - Veri kumelerinin uretimi ve test verisi yalitim denetimi (datasets.ts).
 *   - Cevrimdisi egitim ve salt-okunur cikarim (train.ts, inference.ts).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe, it } from 'node:test';
import type { CandidateId, CandidateFeatures, EventId, MemoryCandidate } from '../../src/domain/types.js';
import {
  ContextualBandit,
  DEFAULT_BANDIT_PARAMS,
  DEFAULT_REWARD_TABLE,
  DeterministicRandom,
  extractContextKey,
  FixedPolicy,
  generateDatasetSplits,
  isDirectApproval,
  loadDatasetSplit,
  persistDatasetSplits,
  PolicyInference,
  SimulatedPlayer,
  trainBanditPolicy,
  type LabeledCandidate,
} from '../../src/learning/index.js';
import { PolicyStorageManager } from '../../src/storage/read-only-policy.js';

// Testler icin ornek hafiza adayi uretici yardimci fonksiyon.
function createDummyCandidate(
  overrides: Partial<MemoryCandidate> = {},
  featureOverrides: Partial<CandidateFeatures> = {},
): MemoryCandidate {
  const defaultFeatures: CandidateFeatures = {
    candidate_type: 'resource_location',
    explicit_memory_request: false,
    player_named_location: false,
    task_relevance: true,
    contains_resource: true,
    contains_chest: false,
    novelty: 'high',
    similar_record_exists: false,
    ...featureOverrides,
  };

  return {
    schema_version: '1.0',
    candidate_id: `cand_${randomUUID()}` as CandidateId,
    created_from_event_ids: [`evt_${randomUUID()}` as EventId],
    candidate_type: defaultFeatures.candidate_type,
    summary: 'Örnek meşe ağacı konumu',
    features: defaultFeatures,
    policy_action: 'ask_confirmation',
    status: 'pending',
    ...overrides,
  };
}

describe('Learning Module: Feature Extraction & Approval', () => {
  // Dogrudan onay ifadelerinin dogru tespit edildigini test eder.
  it('doğrudan onay ifadelerini doğru tespit eder', () => {
    assert.strictEqual(isDirectApproval('Lütfen bunu hatırla bot'), true);
    assert.strictEqual(isDirectApproval('burayı hatırla ileride geleceğiz'), true);
    assert.strictEqual(isDirectApproval('burası önemli bir maden'), true);
    assert.strictEqual(isDirectApproval('koordinatları hafızana kaydet'), true);
    assert.strictEqual(isDirectApproval('merhaba nasılsın'), false);
    assert.strictEqual(isDirectApproval('burada biraz odun var'), false);
  });

  // Aday ozelliklerinden ayrik ve tekil baglam anahtarinin cikarildigini test eder.
  it('bağlam anahtarını ayrık ve tutarlı şekilde üretir', () => {
    const f1: CandidateFeatures = {
      candidate_type: 'named_place',
      explicit_memory_request: false,
      player_named_location: true,
      task_relevance: true,
      contains_resource: false,
      contains_chest: false,
      novelty: 'high',
      similar_record_exists: false,
    };
    const key1 = extractContextKey(f1);
    assert.strictEqual(key1, 'named_place:named:relevant:no_chest:no_resource:high:no_sim');

    const f2: CandidateFeatures = {
      ...f1,
      player_named_location: false,
      novelty: 'low',
    };
    const key2 = extractContextKey(f2);
    assert.strictEqual(key2, 'named_place:unnamed:relevant:no_chest:no_resource:low:no_sim');
    assert.notStrictEqual(key1, key2);
  });
});

describe('Learning Module: Simulated Player & Rewards', () => {
  const player = new SimulatedPlayer(DEFAULT_REWARD_TABLE);
  const cand = createDummyCandidate();

  // Onemli bir kayit icin onay soruldugunda oyuncunun +1.0 odul vermesini test eder.
  it('önemli adaya onay sorulduğunda +1.0 ve approved döner', () => {
    const fb = player.evaluateCandidate(cand, 'ask_confirmation', 'important', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, 1.0);
    assert.strictEqual(fb.player_response, 'approved');
    assert.strictEqual(fb.importance_label, 'important');
    assert.strictEqual(fb.policy_action, 'ask_confirmation');
    assert.ok(fb.feedback_id.startsWith('fb_'));
  });

  // Onemli kayit sorulmadan atlandiginda oyuncunun -1.0 ceza vermesini test eder.
  it('önemli aday atlandığında -1.0 ve null döner (ceza)', () => {
    const fb = player.evaluateCandidate(cand, 'skip_candidate', 'important', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, -1.0);
    assert.strictEqual(fb.player_response, null);
  });

  // Onemsiz kayit sessizce atlandiginda oyuncunun +0.5 pozitif odul vermesini test eder.
  it('önemsiz aday atlandığında +0.5 ve null döner (sessiz onay)', () => {
    const fb = player.evaluateCandidate(cand, 'skip_candidate', 'unimportant', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, 0.5);
    assert.strictEqual(fb.player_response, null);
  });

  // Onemsiz kayit icin gereksiz soru soruldugunda oyuncunun -0.25 ceza vermesini test eder.
  it('önemsiz aday için onay sorulduğunda -0.25 ve rejected döner', () => {
    const fb = player.evaluateCandidate(cand, 'ask_confirmation', 'unimportant', 'train', '0.1.0');
    assert.strictEqual(fb.simulated_reward, -0.25);
    assert.strictEqual(fb.player_response, 'rejected');
  });
});

describe('Learning Module: Fixed Policy (F0 Baseline)', () => {
  const f0 = new FixedPolicy();

  // Acik onay ifadelerinde sabit politikanin onay sorma karari vermesini test eder.
  it('doğrudan onay veya direct_approve durumunda daima ask_confirmation döner', () => {
    const directCand = createDummyCandidate({ policy_action: 'direct_approve' });
    assert.strictEqual(f0.decide(directCand), 'ask_confirmation');

    const phraseCand = createDummyCandidate({ summary: 'bunu hatırla evimiz burası' });
    assert.strictEqual(f0.decide(phraseCand), 'ask_confirmation');
  });

  // Oyuncunun adlandirdigi konum veya sandik varliginda onay sorma karari verir.
  it('adlandırılmış konum veya sandık için ask_confirmation döner', () => {
    const namedCand = createDummyCandidate({}, { player_named_location: true });
    assert.strictEqual(f0.decide(namedCand), 'ask_confirmation');

    const chestCand = createDummyCandidate({}, { contains_chest: true });
    assert.strictEqual(f0.decide(chestCand), 'ask_confirmation');
  });

  // Siradan ve gorevle iliskisiz kaynaklarda adayin atlanmasini (skip) test eder.
  it('sıradan veya mükerrer kaynak için skip_candidate döner', () => {
    const routineCand = createDummyCandidate({}, {
      player_named_location: false,
      contains_chest: false,
      task_relevance: false,
      novelty: 'low',
      similar_record_exists: true,
    });
    assert.strictEqual(f0.decide(routineCand), 'skip_candidate');
  });
});

describe('Learning Module: Contextual Bandit (F1 Policy)', () => {
  // Deterministik rastgele sayi ureticisinin ayni tohumla ayni seriyi verdigini test eder.
  it('deterministik PRNG aynı tohumla aynı sayı dizisini üretir', () => {
    const rng1 = new DeterministicRandom(22011645);
    const rng2 = new DeterministicRandom(22011645);

    const seq1 = [rng1.next(), rng1.next(), rng1.next()];
    const seq2 = [rng2.next(), rng2.next(), rng2.next()];
    assert.deepStrictEqual(seq1, seq2);
  });

  // Q degerleri ve ziyaret sayilarinin artimsal ortalama formuluyle guncellenmesini dogrular.
  it('Q değerlerini ve ziyaret sayılarını artımsal ortalamayla doğru günceller', () => {
    const bandit = new ContextualBandit({ epsilon_start: 0.0 }); // Kesif kapali.
    const cand = createDummyCandidate();

    // 1. Odul: +1.0
    bandit.update(cand, 'ask_confirmation', 1.0);
    let contexts = bandit.exportContexts();
    const key = extractContextKey(cand.features);
    assert.strictEqual(contexts[key]?.counts.ask_confirmation, 1);
    assert.strictEqual(contexts[key]?.ask_confirmation, 1.0);

    // 2. Odul: -1.0 -> Ortalama (1.0 + -1.0) / 2 = 0.0
    bandit.update(cand, 'ask_confirmation', -1.0);
    contexts = bandit.exportContexts();
    assert.strictEqual(contexts[key]?.counts.ask_confirmation, 2);
    assert.strictEqual(contexts[key]?.ask_confirmation, 0.0);

    // skip_candidate secenegine +0.5 odul ver.
    bandit.update(cand, 'skip_candidate', 0.5);
    contexts = bandit.exportContexts();
    assert.strictEqual(contexts[key]?.counts.skip_candidate, 1);
    assert.strictEqual(contexts[key]?.skip_candidate, 0.5);

    // Artik greedy secimde skip_candidate (0.5 > 0.0) secilmelidir.
    const action = bandit.selectAction(cand, false);
    assert.strictEqual(action, 'skip_candidate');
  });

  // Epsilon kesif parametresinin her adimda azalarak alt sinira ulasmasini test eder.
  it('epsilon parametresini belirlenen alt sınıra kadar azaltır', () => {
    const bandit = new ContextualBandit({
      epsilon_start: 0.3,
      epsilon_decay: 0.5,
      epsilon_min: 0.05,
    });

    bandit.decayEpsilon(); // 0.15
    assert.strictEqual(bandit.getEpsilon(), 0.15);
    bandit.decayEpsilon(); // 0.075
    assert.strictEqual(bandit.getEpsilon(), 0.075);
    bandit.decayEpsilon(); // 0.05 (asgari sinira ulasir)
    assert.strictEqual(bandit.getEpsilon(), 0.05);
    bandit.decayEpsilon();
    assert.strictEqual(bandit.getEpsilon(), 0.05);
  });
});

describe('Learning Module: Datasets Generation & Isolation', () => {
  // 30 egitim, 10 gelistirme ve 20 test adayinin mukerrersiz olusturuldugunu dogrular.
  it('hedef 30 eğitim, 10 geliştirme ve 20 test adayını eksiksiz ve yalıtılmış üretir', () => {
    const splits = generateDatasetSplits();

    assert.strictEqual(splits.train.length, 30);
    assert.strictEqual(splits.development.length, 10);
    assert.strictEqual(splits.test.length, 20);

    // Olay ve aday kimlikleri kumeler arasinda benzersiz olmali.
    const allCandIds = new Set<string>();
    const allEvtIds = new Set<string>();

    for (const split of ['train', 'development', 'test'] as const) {
      for (const item of splits[split]) {
        assert.ok(!allCandIds.has(item.candidate.candidate_id), `Mükerrer candidate_id: ${item.candidate.candidate_id}`);
        allCandIds.add(item.candidate.candidate_id);

        for (const evtId of item.candidate.created_from_event_ids) {
          assert.ok(!allEvtIds.has(evtId), `Mükerrer event_id: ${evtId}`);
          allEvtIds.add(evtId);
        }
      }
    }
  });

  // Veri kumelerinin JSONL dosyalarina yazilip geri okunabilmesini test eder.
  it('veri kümelerini JSONL dosyalarına başarıyla yazar ve okur', async () => {
    const tempDir = join(tmpdir(), `datasets_${randomUUID()}`);
    try {
      const originalSplits = generateDatasetSplits();
      await persistDatasetSplits(tempDir, originalSplits);

      const loadedTrain = await loadDatasetSplit(tempDir, 'train');
      const loadedDev = await loadDatasetSplit(tempDir, 'development');
      const loadedTest = await loadDatasetSplit(tempDir, 'test');

      assert.strictEqual(loadedTrain.length, 30);
      assert.strictEqual(loadedDev.length, 10);
      assert.strictEqual(loadedTest.length, 20);

      assert.strictEqual(loadedTrain[0]?.candidate.candidate_id, originalSplits.train[0]?.candidate.candidate_id);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Learning Module: Offline Training & Read-Only Inference', () => {
  // Egitim dongusunu, test sizintisi korumasini ve cikarimda salt-okunur calismayi test eder.
  it('eğitim döngüsünü yürütür, test sızıntısını engeller ve çıkarımda salt-okunur çalışır', async () => {
    const tempPolicyFile = join(tmpdir(), `policy_${randomUUID()}.json`);
    try {
      const storage = new PolicyStorageManager(tempPolicyFile);
      const splits = generateDatasetSplits();

      // 1. Guvenlik Denetimi: Test verisi egitim listesine karisirsa hata firlatmali.
      const leakedTrain: LabeledCandidate[] = [...splits.train, splits.test[0]!];
      await assert.rejects(
        async () => trainBanditPolicy(leakedTrain, splits.development, storage),
        /GÜVENLİK İHLALİ/,
      );

      // 2. Gecerli Egitim Dongusu.
      const result = await trainBanditPolicy(splits.train, splits.development, storage, {
        episodes: 5,
      });

      assert.strictEqual(result.trainedPolicy.trained, true);
      assert.strictEqual(result.trainedPolicy.training_examples, 30);
      assert.strictEqual(result.trainedPolicy.development_examples, 10);
      assert.ok(result.developmentScore > 0, 'Geliştirme skoru pozitif olmalı');

      // 3. Cikarim (Inference): Salt okunur politika yukleme ve karar verme.
      const inference = new PolicyInference(storage);
      await inference.load();
      const loadedState = inference.getPolicyState();
      assert.strictEqual(loadedState.trained, true);

      // Cikarim sirasinda onemli sandik adayinda ask_confirmation karari vermeli.
      const testChestCand = splits.test.find(
        (t) => t.candidate.features.contains_chest && t.importance_label === 'important',
      )!.candidate;
      const decision = inference.decide(testChestCand);
      assert.strictEqual(decision, 'ask_confirmation');

      // Cikarim sirasinda dogrudan onay ifadesi varsa daima ask_confirmation donmeli.
      const directApproved = createDummyCandidate({ summary: 'bunu hatırla buraya döneceğiz' });
      assert.strictEqual(inference.decide(directApproved), 'ask_confirmation');
    } finally {
      await rm(tempPolicyFile, { force: true });
    }
  });
});
