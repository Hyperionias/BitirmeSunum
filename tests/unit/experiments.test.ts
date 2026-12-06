/**
 * experiments.test.ts - Experiment manifest, runners and evaluator unit tests.
 *
 * This file tests the experiment infrastructure under src/experiments/:
 *   - Manifest and scenario definitions (36 main memory runs + 2 separate policy runs).
 *   - Append-only JSONL metric writing and averaging.
 *   - End-to-end execution of the M0, M1, M2 memory comparison and F0/F1 feedback runs.
 *   - Answer key and hidden world state leak checks.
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

// Experiment configuration constant (36 memory runs and 30/10/20 data split).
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
  // Verifies 4 scenarios x 3 methods x 3 repetitions = 36 main runs and 2 separate policy runs.
  it('produces 36 main memory runs and 2 separate policy runs with default parameters', () => {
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

  // Tests that searching by run id returns the right run and type.
  it('finds runs by unique ids and distinguishes their types', () => {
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

  // Verifies that answer keys and hidden blocks are hidden in the scenario definitions given to the agent.
  it('hides the answer key and hidden world state from the agent in scenario definitions', () => {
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
  // Tests appending, reading and averaging metric records in a JSONL file.
  it('appends metrics to a JSONL file, reads them and computes averages', async () => {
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
  // End-to-end test of the 36 main runs, separate F0/F1 training/inference and the evaluation report.
  it('runs the 36 main memory runs, the separate F0/F1 policy comparison and the Evaluator report end to end', async () => {
    const tempMetrics = join(tmpdir(), `exp_all_${randomUUID()}.jsonl`);
    try {
      const memRunner = new MemoryRunner({
        experimentConfig: DEFAULT_EXPERIMENT_CONFIG,
        metricsPath: tempMetrics,
      });

      const memResults = await memRunner.runAll();
      assert.strictEqual(memResults.length, 36);
      assert.strictEqual(memRunner.getSummary().successfulRuns, 36);

      // In S3 (2-hop graph) M2 must find the North Supply Chest; M0 and M1 must say they don't know.
      const m0s3 = memResults.find((r) => r.memoryMode === 'M0' && r.scenario === 'S3' && r.repetition === 1)!;
      const m1s3 = memResults.find((r) => r.memoryMode === 'M1' && r.scenario === 'S3' && r.repetition === 1)!;
      const m2s3 = memResults.find((r) => r.memoryMode === 'M2' && r.scenario === 'S3' && r.repetition === 1)!;

      assert.strictEqual(m0s3.response?.action, 'none');
      assert.strictEqual(m1s3.response?.action, 'none');
      assert.strictEqual(m2s3.response?.action, 'deposit');

      // Separate F0 and F1 policy runner.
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

      // Evaluator report and score comparison.
      const evaluator = new Evaluator(tempMetrics, 22011645);
      const allEvals = await evaluator.evaluateAllExperiments();
      assert.strictEqual(allEvals.length, 38);

      const report = await evaluator.generateComparisonReport();
      assert.strictEqual(report.summary.totalMemoryRuns, 36);
      assert.strictEqual(report.summary.totalFeedbackRuns, 2);
      assert.ok((report.memoryComparison.byMode['M2']?.avgScore ?? 0) > (report.memoryComparison.byMode['M0']?.avgScore ?? 0));

      // Answer key and hidden world leak check.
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
