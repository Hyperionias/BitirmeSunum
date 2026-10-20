/**
 * experiments.test.ts - Deney manifesti, kosuculari ve degerlendirici birim testleri.
 *
 * Bu dosya src/experiments/ altindaki deney altyapisini test eder:
 *   - Manifest ve senaryo tanimlari (36 ana hafiza kosusu + 2 ayri politika kosusu).
 *   - Metriklerin JSONL formatinda eklemeli yazilmasi ve ortalama hesaplanmasi.
 *   - M0, M1, M2 hafiza karsilastirmasi ve F0/F1 geri bildirim kosularinin uctan uca yurutulmesi.
 *   - Cevap anahtari ve gizli dunya durumu sizinti denetimleri.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe, it } from 'node:test';
import type { ExperimentConfig } from '../../src/config/schema.js';
import type { DatasetSplit, EventId } from '../../src/domain/types.js';
import {
  Evaluator,
  FeedbackRunner,
  MemoryRunner,
  collectMetrics,
  computeAverageMetric,
  countPlannedEvaluations,
  createManifest,
  createSharedVerifiedSnapshot,
  evaluateAgentResponseAgainstKey,
  getDatasetSplits,
  getFeedbackRuns,
  getManifest,
  getMemoryRuns,
  getMetricsByRunId,
  getMetricsBySplit,
  getRunById,
  getScenarioAnswerKeys,
  getScenarioDefinitions,
  isFeedbackRun,
  isMemoryRun,
  readMetricsJsonl,
  writeMetricsJsonl,
} from '../../src/experiments/index.js';

// Deney yapilandirma sabiti (36 hafiza kosusu ve 30/10/20 veri ayrimi).
const DEFAULT_EXPERIMENT_CONFIG: ExperimentConfig = {
  schema_version: '1.0',
  random_seed: 22011645,
  memory_comparison: {
    methods: ['M0', 'M1', 'M2'],
    scenarios: ['S1', 'S2', 'S3', 'S4'],
    repetitions: 3,
    planned_evaluations: 36,
    recent_messages: 6,
    shared_memory_budget_tokens: 700,
    shared_verified_snapshot: true,
    shared_embedding_model: true,
    shared_update_rules: true,
    graph: {
      seed_top_k: 3,
      max_hops: 2,
      max_candidate_relations: 20,
    },
  },
  feedback_comparison: {
    methods: ['F0', 'F1'],
    separate_from_memory_comparison: true,
    dataset_target: {
      train: 30,
      development: 10,
      test: 20,
    },
    update_policy_during_test: false,
    requires_frozen_policy: true,
  },
};

describe('Experiments Module: Manifest & Scenarios', () => {
  // 4 senaryo x 3 yontem x 3 tekrar = 36 ana kosu ve 2 ayri politika kosusu uretimini dogrular.
  it('varsayılan parametrelerle 36 ana hafıza koşusu ve 2 ayrı politika koşusu üretir', () => {
    const manifest = createManifest(22011645);
    const validated = getManifest(manifest);

    assert.strictEqual(validated.schemaVersion, '1.0');
    assert.strictEqual(validated.randomSeed, 22011645);
    assert.strictEqual(manifest.runs.length, 38);

    const memoryRuns = getMemoryRuns(manifest);
    const feedbackRuns = getFeedbackRuns(manifest);

    assert.strictEqual(memoryRuns.length, 36);
    assert.strictEqual(feedbackRuns.length, 2);
    assert.strictEqual(countPlannedEvaluations(manifest), 36);

    const splits = getDatasetSplits(manifest);
    assert.strictEqual(splits.train, 30);
    assert.strictEqual(splits.development, 10);
    assert.strictEqual(splits.test, 20);
  });

  // Kosu kimlikleri ile arama yapildiginda dogru kosunun ve tipin donduruldugunu test eder.
  it('koşuları benzersiz kimliklerle bulur ve türlerini ayırt eder', () => {
    const manifest = createManifest(22011645);
    const memRun = getRunById(manifest, 'memory_0000');
    assert.ok(memRun && isMemoryRun(memRun));
    assert.strictEqual(memRun.memoryMode, 'M0');
    assert.strictEqual(memRun.scenario, 'S1');

    const fbRun = getRunById(manifest, 'feedback_0000');
    assert.ok(fbRun && isFeedbackRun(fbRun));
    assert.strictEqual(fbRun.method, 'F0');

    assert.strictEqual(getRunById(manifest, 'non_existent'), undefined);
  });

  // Ajana verilen senaryo tanimlarinda cevap anahtarlarinin ve gizli bloklarin gizlendigini dogrular.
  it('senaryo tanımlarında cevap anahtarını ve gizli dünya durumunu ajandan gizler', () => {
    const defs = getScenarioDefinitions();
    const keys = getScenarioAnswerKeys();

    for (const s of ['S1', 'S2', 'S3', 'S4'] as const) {
      assert.strictEqual(defs[s].recentMessages.length, 6);
      assert.ok(!('hiddenTruthBlockPosition' in defs[s]));
      assert.ok('hiddenTruthBlockPosition' in keys[s]);
    }

    const snapshot = createSharedVerifiedSnapshot();
    assert.strictEqual(snapshot.entities.length, 4);
    assert.strictEqual(snapshot.relations.length, 3);
  });
});

describe('Experiments Module: Metrics JSONL & Aggregation', () => {
  // Metrik kayitlarinin JSONL dosyasina eklenmesi, okunmasi ve ortalamasinin alinmasini test eder.
  it('ölçümleri JSONL dosyasına eklemeli yazar, okur ve ortalamasını hesaplar', async () => {
    const tempFile = join(tmpdir(), `metrics_${randomUUID()}.jsonl`);
    try {
      const e1 = collectMetrics('memory_0000', 22011645, '1.0.0', 'inst_1', DEFAULT_EXPERIMENT_CONFIG, { score: 80 }, 'test', 0);
      const e2 = collectMetrics('memory_0001', 22011645, '1.0.0', 'inst_1', DEFAULT_EXPERIMENT_CONFIG, { score: 100 }, 'train', 1);

      await writeMetricsJsonl(tempFile, [e1, e2]);
      const loaded = await readMetricsJsonl(tempFile);

      assert.strictEqual(loaded.length, 2);
      assert.strictEqual(computeAverageMetric(loaded, 'score'), 90);
      assert.strictEqual(computeAverageMetric(loaded, 'missing_key'), null);

      const testOnly = getMetricsBySplit(loaded, 'test' as DatasetSplit);
      assert.strictEqual(testOnly.length, 1);

      const run0 = getMetricsByRunId(loaded, 'memory_0000');
      assert.strictEqual(run0.length, 1);
    } finally {
      await rm(tempFile, { force: true });
    }
  });
});

describe('Experiments Module: 36 Memory Runs, Separate F0/F1 Runner & Evaluator', () => {
  // 36 ana deney kosusunu, ayri F0/F1 egitim/cikarimini ve degerlendirme raporunu uctan uca test eder.
  it('36 ana hafıza koşusunu, ayrı F0/F1 politika karşılaştırmasını ve Evaluator raporunu uçtan uca yürütür', async () => {
    const tempMetrics = join(tmpdir(), `exp_all_${randomUUID()}.jsonl`);
    try {
      const memRunner = new MemoryRunner({
        experimentConfig: DEFAULT_EXPERIMENT_CONFIG,
        metricsPath: tempMetrics,
      });

      const memResults = await memRunner.runAll();
      assert.strictEqual(memResults.length, 36);
      assert.strictEqual(memRunner.getSummary().successfulRuns, 36);

      // M2, S3 (2-adimli graf) senaryosunda Kuzey Erzak Sandigini bulmali; M0 ve M1 ise bilmedigini soylemeli.
      const m0s3 = memResults.find((r) => r.memoryMode === 'M0' && r.scenario === 'S3' && r.repetition === 1)!;
      const m1s3 = memResults.find((r) => r.memoryMode === 'M1' && r.scenario === 'S3' && r.repetition === 1)!;
      const m2s3 = memResults.find((r) => r.memoryMode === 'M2' && r.scenario === 'S3' && r.repetition === 1)!;

      assert.strictEqual(m0s3.response?.action, 'none');
      assert.strictEqual(m1s3.response?.action, 'none');
      assert.strictEqual(m2s3.response?.action, 'deposit');

      // Ayri F0 ve F1 politika kosucusu.
      const fbRunner = new FeedbackRunner({
        experimentConfig: DEFAULT_EXPERIMENT_CONFIG,
        metricsPath: tempMetrics,
      });

      const fbResults = await fbRunner.runAll();
      assert.strictEqual(fbResults.length, 2);
      assert.strictEqual(fbResults[0]?.method, 'F0');
      assert.strictEqual(fbResults[1]?.method, 'F1');
      assert.strictEqual(fbResults[0]?.feedbackRecords.length, 20);
      assert.strictEqual(fbResults[1]?.feedbackRecords.length, 20);

      // Degerlendirici (Evaluator) raporu ve skor karsilastirmasi.
      const evaluator = new Evaluator(tempMetrics, 22011645);
      const allEvals = await evaluator.evaluateAllExperiments();
      assert.strictEqual(allEvals.length, 38);

      const report = await evaluator.generateComparisonReport();
      assert.strictEqual(report.summary.totalMemoryRuns, 36);
      assert.strictEqual(report.summary.totalFeedbackRuns, 2);
      assert.ok((report.memoryComparison.byMode['M2']?.avgScore ?? 0) > (report.memoryComparison.byMode['M0']?.avgScore ?? 0));

      // Cevap anahtari ve gizli dunya sizinti kontrolu.
      const cleanScore = evaluateAgentResponseAgainstKey(
        'S3',
        m2s3.response!,
        m2s3.retrievedEvidenceIds as readonly EventId[],
      );
      assert.strictEqual(cleanScore.leakedHiddenTruth, false);
      assert.strictEqual(cleanScore.actionMatch, true);
      assert.strictEqual(cleanScore.overallScore, 100);
    } finally {
      await rm(tempMetrics, { force: true });
    }
  });
});
