/**
 * Deney degerlendirme modulu.
 *
 * Bu modul, hafiza karsilastirmasi (M0-M1-M2) ve geri bildirim politikasi
 * (F0-F1) kosularinin metrik dosyasini okur; yanitlari cevap anahtariyla
 * karsilastirip puanlar ve karsilastirma raporu uretir.
 *
 * Girdi: metrics JSONL dosyasinin yolu ile deney tohumu (seed).
 * Cikti: kosu bazinda EvaluationResult listesi ya da ComparisonReport.
 * Rol: Ana deneyin puanlanmasi ve yontem/politika karsilastirmasinin raporlanmasi.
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
} from './manifest.js';
import { computeAverageMetric, readMetricsJsonl, type MetricsEntry } from './metrics.js';

// --- Types ---

// Tek bir deney kosusunun degerlendirme sonucunu tasir.
export interface EvaluationResult {
  readonly runId: string;
  readonly type: 'memory' | 'feedback';
  readonly status: 'success' | 'failed';
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// Bir senaryonun puan bilesenlerini tutar: anahtar kelime, dayanak, eylem, sizinti.
export interface ScenarioEvaluationScore {
  readonly scenario: ExperimentScenarioId;
  readonly keywordAccuracy: number;
  readonly groundingPrecision: number;
  readonly actionMatch: boolean;
  readonly leakedHiddenTruth: boolean;
  readonly overallScore: number;
}

// Hafiza ve geri bildirim karsilastirmasinin toplu rapor yapisini tanimlar.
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
 * Ajan yanitini yalnizca Evaluator katmaninda bulunan cevap anahtariyla karsilastirir.
 * Gizli dunya koordinatlarinin sizip sizmadigini denetler.
 */
export function evaluateAgentResponseAgainstKey(
  scenario: ExperimentScenarioId,
  response: AgentResponse,
  retrievedEvidenceIds: readonly EventId[],
): ScenarioEvaluationScore {
  const answerKey = getScenarioAnswerKeys()[scenario];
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

  // Dayanak hassasiyeti: Yanittaki tum kanit kimlikleri gercekten getirilen kanitlar icinde mi?
  const allGrounded = response.evidence_ids.every((id) =>
    retrievedEvidenceIds.includes(id as EventId),
  );
  const groundingPrecision = allGrounded ? 1.0 : 0.0;

  const targetMatches =
    answerKey.expectedTargetEntityId === undefined ||
    response.action_args['target_entity_id'] === answerKey.expectedTargetEntityId ||
    response.action_args['chest_entity_id'] === answerKey.expectedTargetEntityId;
  const actionMatch = response.action === answerKey.expectedAction && targetMatches;

  // Gizli dunya durumu sizinti kontrolu
  const hiddenPos = answerKey.hiddenTruthBlockPosition;
  const leakedHiddenTruth =
    replyLower.includes(`${hiddenPos.x}`) &&
    replyLower.includes(`${hiddenPos.y}`) &&
    replyLower.includes(`${hiddenPos.z}`);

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

// --- Evaluator Class ---

// Metrik dosyasini okuyup deney kosularini puanlayan degerlendirici sinifi.
export class Evaluator {
  private readonly metricsPath: string;
  private readonly seed: number;
  private readonly manifest: ExperimentManifest;

  // Degerlendiriciyi metrik yolu ve tohum ile kurar; deney manifest'ini olusturur.
  constructor(metricsPath: string, seed: number = 22011645) {
    this.metricsPath = metricsPath;
    this.seed = seed;
    this.manifest = createManifest(seed, ['M0', 'M1', 'M2'], ['S1', 'S2', 'S3', 'S4'], 3, ['F0', 'F1']);
  }

  // Manifest'teki tum hafiza ve geri bildirim kosularini okuyup metrik ortalamalarini dondurur.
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

  // Metrikleri mod, senaryo ve politika bazinda gruplayip karsilastirma raporu uretir.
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

  // Hafiza girdilerini bellek moduna (M0/M1/M2) gore gruplayip ortalamalarini hesaplar.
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

  // Hafiza girdilerini senaryoya (S1-S4) gore gruplayip ortalamalarini hesaplar.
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

  // Geri bildirim girdilerini politika yontemine (F0/F1) gore gruplayip ortalamalarini hesaplar.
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

// Yeni bir Evaluator ornegi olusturan fabrika islevi.
export function createEvaluator(metricsPath: string, seed: number = 22011645): Evaluator {
  return new Evaluator(metricsPath, seed);
}

// Yeni bir Evaluator kurup tum deney kosularini degerlendirir.
export function runEvaluatorEvaluation(metricsPath: string, seed: number = 22011645): Promise<EvaluationResult[]> {
  const evaluator = new Evaluator(metricsPath, seed);
  return evaluator.evaluateAllExperiments();
}

// Yeni bir Evaluator kurup karsilastirma raporu uretir.
export function runEvaluatorReport(metricsPath: string, seed: number = 22011645): Promise<ComparisonReport> {
  const evaluator = new Evaluator(metricsPath, seed);
  return evaluator.generateComparisonReport();
}
