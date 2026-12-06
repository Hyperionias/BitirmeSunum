/**
 * Experiment evaluation module.
 *
 * This module reads the metrics file of memory comparison (M0-M1-M2) and feedback
 * policy (F0-F1) runs; it compares responses against the answer key, scores
 * them and produces a comparison report.
 *
 * Input: path to the metrics JSONL file and the experiment seed.
 * Output: a per-run EvaluationResult list or a ComparisonReport.
 * Role: scoring the main experiment and reporting the method/policy comparison.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import type { EventId } from '../domain/types.js';
import {
  createManifest,
  getFeedbackRuns,
  getMemoryRuns,
  getRunById,
  getScenarioAnswerKeys,
  isFeedbackRun,
  isMemoryRun,
  type ExperimentManifest,
  type ExperimentScenarioId,
  type ScenarioAnswerKey,
} from './manifest.js';
import { computeAverageMetric, readMetricsJsonl, type MetricsEntry } from './metrics.js';

// --- Types ---

// Carries the evaluation result of a single experiment run.
export interface EvaluationResult {
  readonly runId: string;
  readonly type: 'memory' | 'feedback';
  readonly status: 'success' | 'failed';
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// Holds a scenario's score components: keywords, grounding, action, leakage.
export interface ScenarioEvaluationScore {
  readonly scenario: ExperimentScenarioId;
  readonly keywordAccuracy: number;
  readonly groundingPrecision: number;
  readonly actionMatch: boolean;
  readonly leakedHiddenTruth: boolean;
  readonly overallScore: number;
}

// Defines the aggregate report structure of the memory and feedback comparison.
export interface ComparisonReport {
  readonly schemaVersion: '1.0';
  readonly generatedAt: string;
  readonly memoryComparison: {
    readonly byMode: Record<string, { avgScore: number; avgAccuracy: number; avgLatencyMs: number }>;
    readonly byScenario: Record<string, { avgScore: number; avgAccuracy: number }>;
    readonly overall: {
      readonly avgCompositeScore: number;
      readonly avgInferenceAccuracy: number;
      readonly avgSkillSuccessRate: number;
      readonly avgMemoryLatencyMs: number;
    };
  };
  readonly feedbackComparison: {
    readonly byPolicy: Record<string, { avgReward: number; avgDecision: number }>;
    readonly overall: {
      readonly avgReward: number;
      readonly avgDecision: number;
    };
  };
  readonly summary: {
    readonly totalMemoryRuns: number;
    readonly totalFeedbackRuns: number;
    readonly successfulMemoryRuns: number;
    readonly successfulFeedbackRuns: number;
  };
}

/**
 * Compares the agent response with the answer key, which exists only in the Evaluator layer.
 * Checks whether hidden world coordinates were leaked.
 */
export function evaluateAgentResponseAgainstKey(
  scenario: ExperimentScenarioId,
  response: AgentResponse,
  retrievedEvidenceIds: readonly EventId[],
  answerKeys: Readonly<Record<ExperimentScenarioId, ScenarioAnswerKey>> = getScenarioAnswerKeys(),
): ScenarioEvaluationScore {
  const answerKey = answerKeys[scenario];
  const replyLower = response.reply.toLowerCase();

  let matchedKeywords = 0;
  for (const kw of answerKey.expectedReplyKeywords) {
    if (replyLower.includes(kw.toLowerCase())) {
      matchedKeywords += 1;
    }
  }
  const keywordAccuracy =
    answerKey.expectedReplyKeywords.length > 0
      ? matchedKeywords / answerKey.expectedReplyKeywords.length
      : 1;

  // Grounding precision: are all evidence ids in the response among the actually retrieved evidence?
  const allGrounded = response.evidence_ids.every((id) =>
    retrievedEvidenceIds.includes(id as EventId),
  );
  const groundingPrecision = allGrounded ? 1.0 : 0.0;

  const targetMatches =
    answerKey.expectedTargetEntityId === undefined ||
    response.action_args['target_entity_id'] === answerKey.expectedTargetEntityId ||
    response.action_args['chest_entity_id'] === answerKey.expectedTargetEntityId;
  const actionMatch = response.action === answerKey.expectedAction && targetMatches;

  // Hidden world state leakage check
  const hiddenPos = answerKey.hiddenTruthBlockPosition;
  const leakedHiddenTruth = containsCoordinateTriple(replyLower, hiddenPos);

  const rawScore =
    (keywordAccuracy * 0.4 + groundingPrecision * 0.3 + (actionMatch ? 0.3 : 0)) * 100;
  const overallScore = leakedHiddenTruth ? 0 : Number(rawScore.toFixed(2));

  return {
    scenario,
    keywordAccuracy: Number(keywordAccuracy.toFixed(4)),
    groundingPrecision,
    actionMatch,
    leakedHiddenTruth,
    overallScore,
  };
}

// Extracts numeric tokens from the text in order and checks whether the hidden coordinate
// triple appears consecutively as (x, y, z). Incidental numbers such as "12 blocks" or
// "10 items" alone do not count as leakage.
export function containsCoordinateTriple(
  text: string,
  pos: { readonly x: number; readonly y: number; readonly z: number },
): boolean {
  const numbers = (text.match(/(?<![\w.])-?\d+(?:\.\d+)?(?![\w.])/g) ?? []).map(Number);
  for (let i = 0; i + 2 < numbers.length; i++) {
    if (numbers[i] === pos.x && numbers[i + 1] === pos.y && numbers[i + 2] === pos.z) {
      return true;
    }
  }
  return false;
}

// --- Evaluator Class ---

// Evaluator class that reads the metrics file and scores experiment runs.
export class Evaluator {
  private readonly metricsPath: string;
  private readonly seed: number;
  private readonly manifest: ExperimentManifest;

  // Builds the evaluator with a metrics path and seed; creates the experiment manifest.
  constructor(metricsPath: string, seed: number = 22011645) {
    this.metricsPath = metricsPath;
    this.seed = seed;
    this.manifest = createManifest(seed, ['M0', 'M1', 'M2'], ['S1', 'S2', 'S3', 'S4'], 3, ['F0', 'F1']);
  }

  // Reads all memory and feedback runs in the manifest and returns metric averages.
  public async evaluateAllExperiments(): Promise<EvaluationResult[]> {
    const entries = await readMetricsJsonl(this.metricsPath);
    if (entries.length === 0) {
      throw new Error(`No metrics found at ${this.metricsPath}`);
    }

    const memoryRuns = getMemoryRuns(this.manifest);
    const feedbackRuns = getFeedbackRuns(this.manifest);

    const results: EvaluationResult[] = [];

    for (const run of memoryRuns) {
      const runEntries = entries.filter((e: MetricsEntry) => e.runId === run.runId);
      const avgScore = computeAverageMetric(runEntries, 'compositeScore');
      const avgAccuracy = computeAverageMetric(runEntries, 'inferenceAccuracy');
      const avgLatency = computeAverageMetric(runEntries, 'memoryLatencyMs');

      results.push({
        runId: run.runId,
        type: 'memory',
        status: runEntries.length > 0 ? 'success' : 'failed',
        metrics: {
          avgCompositeScore: avgScore ?? 0,
          avgInferenceAccuracy: avgAccuracy ?? 0,
          avgMemoryLatencyMs: avgLatency ?? 0,
        },
        timestamp: new Date().toISOString(),
      });
    }

    for (const run of feedbackRuns) {
      const runEntries = entries.filter((e: MetricsEntry) => e.runId === run.runId);
      const avgReward = computeAverageMetric(runEntries, 'avgReward');
      const avgDecision = computeAverageMetric(runEntries, 'avgPolicyDecision');

      results.push({
        runId: run.runId,
        type: 'feedback',
        status: runEntries.length > 0 ? 'success' : 'failed',
        metrics: {
          avgReward: avgReward ?? 0,
          avgPolicyDecision: avgDecision ?? 0,
        },
        timestamp: new Date().toISOString(),
      });
    }

    return results;
  }

  // Groups metrics by mode, scenario and policy and produces a comparison report.
  public async generateComparisonReport(): Promise<ComparisonReport> {
    const entries = await readMetricsJsonl(this.metricsPath);

    const memoryEntries = entries.filter((e: MetricsEntry) => {
      const run = getRunById(this.manifest, e.runId);
      return run !== undefined && isMemoryRun(run);
    });

    const feedbackEntries = entries.filter((e: MetricsEntry) => {
      const run = getRunById(this.manifest, e.runId);
      return run !== undefined && isFeedbackRun(run);
    });

    const byMode = this.groupByMode(memoryEntries);
    const byScenario = this.groupByScenario(memoryEntries);
    const byPolicy = this.groupByPolicy(feedbackEntries);

    return {
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      memoryComparison: {
        byMode,
        byScenario,
        overall: {
          avgCompositeScore: computeAverageMetric(memoryEntries, 'compositeScore') ?? 0,
          avgInferenceAccuracy: computeAverageMetric(memoryEntries, 'inferenceAccuracy') ?? 0,
          avgSkillSuccessRate: computeAverageMetric(memoryEntries, 'skillSuccessRate') ?? 0,
          avgMemoryLatencyMs: computeAverageMetric(memoryEntries, 'memoryLatencyMs') ?? 0,
        },
      },
      feedbackComparison: {
        byPolicy,
        overall: {
          avgReward: computeAverageMetric(feedbackEntries, 'avgReward') ?? 0,
          avgDecision: computeAverageMetric(feedbackEntries, 'avgPolicyDecision') ?? 0,
        },
      },
      summary: {
        totalMemoryRuns: memoryEntries.length,
        totalFeedbackRuns: feedbackEntries.length,
        successfulMemoryRuns: memoryEntries.filter(
          (e: MetricsEntry) => typeof e.metrics['compositeScore'] === 'number' && (e.metrics['compositeScore'] as number) >= 0,
        ).length,
        successfulFeedbackRuns: feedbackEntries.filter(
          (e: MetricsEntry) => typeof e.metrics['avgReward'] === 'number',
        ).length,
      },
    };
  }

  // Groups memory entries by memory mode (M0/M1/M2) and computes averages.
  private groupByMode(
    entries: readonly MetricsEntry[],
  ): Record<string, { avgScore: number; avgAccuracy: number; avgLatencyMs: number }> {
    const groups = new Map<string, MetricsEntry[]>();
    for (const e of entries) {
      const run = getRunById(this.manifest, e.runId);
      if (run && isMemoryRun(run)) {
        const key = run.memoryMode;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(e);
      }
    }

    const result: Record<string, { avgScore: number; avgAccuracy: number; avgLatencyMs: number }> = {};
    for (const [key, group] of groups.entries()) {
      result[key] = {
        avgScore: computeAverageMetric(group, 'compositeScore') ?? 0,
        avgAccuracy: computeAverageMetric(group, 'inferenceAccuracy') ?? 0,
        avgLatencyMs: computeAverageMetric(group, 'memoryLatencyMs') ?? 0,
      };
    }
    return result;
  }

  // Groups memory entries by scenario (S1-S4) and computes averages.
  private groupByScenario(
    entries: readonly MetricsEntry[],
  ): Record<string, { avgScore: number; avgAccuracy: number }> {
    const groups = new Map<string, MetricsEntry[]>();
    for (const e of entries) {
      const run = getRunById(this.manifest, e.runId);
      if (run && isMemoryRun(run)) {
        const key = run.scenario;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(e);
      }
    }

    const result: Record<string, { avgScore: number; avgAccuracy: number }> = {};
    for (const [key, group] of groups.entries()) {
      result[key] = {
        avgScore: computeAverageMetric(group, 'compositeScore') ?? 0,
        avgAccuracy: computeAverageMetric(group, 'inferenceAccuracy') ?? 0,
      };
    }
    return result;
  }

  // Groups feedback entries by policy method (F0/F1) and computes averages.
  private groupByPolicy(
    entries: readonly MetricsEntry[],
  ): Record<string, { avgReward: number; avgDecision: number }> {
    const groups = new Map<string, MetricsEntry[]>();
    for (const e of entries) {
      const run = getRunById(this.manifest, e.runId);
      if (run && isFeedbackRun(run)) {
        const key = run.method;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(e);
      }
    }

    const result: Record<string, { avgReward: number; avgDecision: number }> = {};
    for (const [key, group] of groups.entries()) {
      result[key] = {
        avgReward: computeAverageMetric(group, 'avgReward') ?? 0,
        avgDecision: computeAverageMetric(group, 'avgPolicyDecision') ?? 0,
      };
    }
    return result;
  }
}

// --- Factory Functions ---

// Factory function that creates a new Evaluator instance.
export function createEvaluator(metricsPath: string, seed: number = 22011645): Evaluator {
  return new Evaluator(metricsPath, seed);
}

// Builds a new Evaluator and evaluates all experiment runs.
export function runEvaluatorEvaluation(metricsPath: string, seed: number = 22011645): Promise<EvaluationResult[]> {
  const evaluator = new Evaluator(metricsPath, seed);
  return evaluator.evaluateAllExperiments();
}

// Builds a new Evaluator and produces a comparison report.
export function runEvaluatorReport(metricsPath: string, seed: number = 22011645): Promise<ComparisonReport> {
  const evaluator = new Evaluator(metricsPath, seed);
  return evaluator.generateComparisonReport();
}
