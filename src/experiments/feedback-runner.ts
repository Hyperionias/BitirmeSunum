/**
 * Feedback policy experiment runner.
 *
 * This module runs the F0 (fixed) and F1 (learned) policies on frozen test
 * candidates; it collects rewards from the simulated player and writes metrics
 * to a JSONL file.
 *
 * Input: FeedbackRunnerConfig (app and experiment configuration, metrics path,
 *        optional policy, simulated player and data splits).
 * Output: a per-run FeedbackExperimentResult list.
 * Role: testing the policy that learns for which memory candidates to ask for confirmation.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig, ExperimentConfig, MemoryPolicyConfig } from '../config/schema.js';
import type { DatasetSplit, FeedbackRecord, PolicyAction } from '../domain/types.js';
import { generateDatasetSplits, type LabeledCandidate } from '../learning/datasets.js';
import { FixedPolicy } from '../learning/fixed-policy.js';
import { PolicyInference } from '../learning/inference.js';
import { SimulatedPlayer } from '../learning/simulated-player.js';
import { trainBanditPolicy, trainingOptionsFromMemoryPolicy } from '../learning/train.js';
import { PolicyStorageManager } from '../storage/read-only-policy.js';
import {
  createManifest,
  getFeedbackRuns,
  getRunById,
  isFeedbackRun,
  type ExperimentManifest,
  type FeedbackMethod,
  type FeedbackRun,
} from './manifest.js';
import { collectMetrics, computeAverageMetric, writeMetricsJsonl } from './metrics.js';

// Tracks the execution state of a feedback run.
export interface FeedbackRunState {
  readonly runId: string;
  readonly method: FeedbackMethod;
  readonly policyVersion: string;
  readonly status: 'pending' | 'running' | 'completed' | 'failed';
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly error?: string | undefined;
  readonly metrics: Record<string, number | string | boolean>;
}

// Carries the completed result of a feedback run.
export interface FeedbackExperimentResult {
  readonly runId: string;
  readonly method: FeedbackMethod;
  readonly policyVersion: string;
  readonly datasetTarget: {
    readonly train: number;
    readonly development: number;
    readonly test: number;
  };
  readonly status: 'success' | 'failed';
  readonly feedbackRecords: readonly FeedbackRecord[];
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// Defines the configuration fields required by the feedback runner.
export interface FeedbackRunnerConfig {
  readonly appConfig?: AppConfig | undefined;
  readonly experimentConfig: ExperimentConfig;
  readonly metricsPath: string;
  readonly seed?: number | undefined;
  readonly fixedPolicy?: FixedPolicy | undefined;
  readonly policyInference?: PolicyInference | undefined;
  readonly policyFilePath?: string | undefined;
  readonly simulatedPlayer?: SimulatedPlayer | undefined;
  readonly datasetSplits?: Readonly<Record<DatasetSplit, readonly LabeledCandidate[]>> | undefined;
  // config/agent/memory-policy.json; if given, rewards and hyperparameters come from here.
  readonly memoryPolicy?: MemoryPolicyConfig | undefined;
}

// Runs feedback experiments and writes their metrics to a file.
export class FeedbackRunner {
  private readonly config: FeedbackRunnerConfig;
  public readonly manifest: ExperimentManifest;
  private readonly feedbackRuns: Map<string, FeedbackRunState>;
  private results: FeedbackExperimentResult[];
  private readonly fixedPolicy: FixedPolicy;
  private readonly simulatedPlayer: SimulatedPlayer;
  private readonly datasetSplits: Readonly<Record<DatasetSplit, readonly LabeledCandidate[]>>;

  // Builds the runner from configuration; creates the manifest and default policy.
  constructor(config: FeedbackRunnerConfig) {
    this.config = config;
    const seed = config.seed ?? config.experimentConfig.random_seed;
    this.manifest = createManifest(
      seed,
      config.experimentConfig.memory_comparison.methods,
      config.experimentConfig.memory_comparison.scenarios,
      config.experimentConfig.memory_comparison.repetitions,
      config.experimentConfig.feedback_comparison.methods,
    );
    this.feedbackRuns = new Map();
    this.results = [];
    this.fixedPolicy = config.fixedPolicy ?? new FixedPolicy();
    this.simulatedPlayer = config.simulatedPlayer ?? new SimulatedPlayer(config.memoryPolicy?.reward_table);
    this.datasetSplits = config.datasetSplits ?? generateDatasetSplits();
  }

  // Resolves the policy inference to use for F1; trains a temporary one if absent.
  private async resolvePolicyInference(): Promise<PolicyInference> {
    if (this.config.policyInference) {
      return this.config.policyInference;
    }

    if (this.config.policyFilePath) {
      const storage = new PolicyStorageManager(this.config.policyFilePath);
      const inference = new PolicyInference(storage);
      await inference.load();
      return inference;
    }

    // Temporary in-memory training (train and development sets only; test set excluded!)
    const seed = this.config.seed ?? this.config.experimentConfig.random_seed;
    const dummyStorage = {
      loadPolicy: async () => {
        throw new Error('No file');
      },
      savePolicy: async () => {
        // File writing is skipped in the test environment
      },
    } as unknown as PolicyStorageManager;

    const trainRes = await trainBanditPolicy(
      this.datasetSplits.train,
      this.datasetSplits.development,
      dummyStorage,
      {
        episodes: 8,
        ...(this.config.memoryPolicy
          ? trainingOptionsFromMemoryPolicy(this.config.memoryPolicy)
          : {}),
        hyperparameters: {
          ...(this.config.memoryPolicy
            ? trainingOptionsFromMemoryPolicy(this.config.memoryPolicy).hyperparameters
            : {}),
          random_seed: seed,
        },
      },
    );

    return new PolicyInference(undefined, {
      ...trainRes.trainedPolicy,
      frozen: true,
    });
  }

  // Runs a single feedback run on the test set.
  public async runSingleExperiment(run: FeedbackRun): Promise<FeedbackExperimentResult> {
    const { runId, method, policyVersion, datasetTarget } = run;
    const startedAt = new Date().toISOString();

    this.feedbackRuns.set(runId, {
      runId,
      method,
      policyVersion,
      status: 'running',
      startedAt,
      metrics: {},
    });

    try {
      const trainSet = this.datasetSplits.train;
      const devSet = this.datasetSplits.development;
      const testSet = this.datasetSplits.test;

      if (
        trainSet.length !== datasetTarget.train ||
        devSet.length !== datasetTarget.development ||
        testSet.length !== datasetTarget.test
      ) {
        throw new Error(
          `Dataset split does not match the target (30/10/20): ${trainSet.length}/${devSet.length}/${testSet.length}`,
        );
      }

      if (run.updatePolicyDuringTest) {
        throw new Error('SAFETY VIOLATION: The policy cannot be updated during testing.');
      }

      const f1Inference = method === 'F1' ? await this.resolvePolicyInference() : null;
      const feedbackRecords: FeedbackRecord[] = [];

      let capturedImportant = 0;
      let missedImportant = 0;
      let unnecessaryQuestions = 0;
      let correctlySkippedUnimportant = 0;
      let askCount = 0;

      // Evaluation is done ONLY on the 20 frozen test candidates; the policy is not updated!
      for (const item of testSet) {
        const action: PolicyAction =
          method === 'F0'
            ? this.fixedPolicy.decide(item.candidate)
            : f1Inference!.decide(item.candidate);

        if (action === 'ask_confirmation') {
          askCount += 1;
        }

        const fb = this.simulatedPlayer.evaluateCandidate(
          item.candidate,
          action,
          item.importance_label,
          'test',
          policyVersion,
        );
        feedbackRecords.push(fb);

        if (item.importance_label === 'important') {
          if (action === 'ask_confirmation') {
            capturedImportant += 1;
          } else {
            missedImportant += 1;
          }
        } else {
          if (action === 'ask_confirmation') {
            unnecessaryQuestions += 1;
          } else {
            correctlySkippedUnimportant += 1;
          }
        }
      }

      const totalReward = feedbackRecords.reduce((acc, r) => acc + r.simulated_reward, 0);
      const avgReward = feedbackRecords.length > 0 ? Number((totalReward / feedbackRecords.length).toFixed(4)) : 0;
      const avgPolicyDecision = feedbackRecords.length > 0 ? Number((askCount / feedbackRecords.length).toFixed(4)) : 0;

      const metrics: Record<string, number | string | boolean> = {
        method,
        policyVersion,
        datasetTrain: trainSet.length,
        datasetDevelopment: devSet.length,
        datasetTest: testSet.length,
        totalEvaluations: feedbackRecords.length,
        totalReward: Number(totalReward.toFixed(4)),
        avgReward,
        avgPolicyDecision,
        capturedImportant,
        missedImportant,
        unnecessaryQuestions,
        correctlySkippedUnimportant,
        policyFrozenDuringTest: true,
      };

      this.feedbackRuns.set(runId, {
        runId,
        method,
        policyVersion,
        status: 'completed',
        startedAt,
        completedAt: new Date().toISOString(),
        metrics,
      });

      return {
        runId,
        method,
        policyVersion,
        datasetTarget,
        status: 'success',
        feedbackRecords,
        metrics,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.feedbackRuns.set(runId, {
        runId,
        method,
        policyVersion,
        status: 'failed',
        startedAt,
        completedAt: new Date().toISOString(),
        error: errorMessage,
        metrics: { error: errorMessage },
      });

      return {
        runId,
        method,
        policyVersion,
        datasetTarget,
        status: 'failed',
        feedbackRecords: [],
        metrics: { error: errorMessage },
        timestamp: new Date().toISOString(),
      };
    }
  }

  // Runs all feedback runs in the manifest sequentially and writes the results to a file.
  public async runAll(): Promise<FeedbackExperimentResult[]> {
    const feedbackRuns = getFeedbackRuns(this.manifest);
    if (feedbackRuns.length === 0) {
      throw new Error('No feedback runs configured in manifest');
    }

    const allResults: FeedbackExperimentResult[] = [];
    for (const run of feedbackRuns) {
      const result = await this.runSingleExperiment(run);
      allResults.push(result);
    }

    await this.writeResultsToFile(allResults);
    this.results = allResults;
    return allResults;
  }

  // Collects result metrics and appends them to the JSONL file.
  private async writeResultsToFile(results: readonly FeedbackExperimentResult[]): Promise<void> {
    const seed = this.config.seed ?? this.config.experimentConfig.random_seed;
    const entries = results.map((r, idx) =>
      collectMetrics(
        r.runId,
        seed,
        '1.0.0',
        `feedback-runner-${randomUUID().slice(0, 8)}`,
        this.config.experimentConfig,
        r.metrics,
        'test',
        idx,
      ),
    );

    await writeMetricsJsonl(this.config.metricsPath, entries);
  }

  // Returns a copy of the stored results.
  public getResults(): FeedbackExperimentResult[] {
    return [...this.results];
  }

  // Returns a copy of the run state map.
  public getRunningState(): Map<string, FeedbackRunState> {
    return new Map(this.feedbackRuns);
  }

  // Computes the average reward across all runs.
  public getAverageReward(): number | null {
    return computeAverageMetric(this.results, 'avgReward');
  }

  // Returns the result for the given run id.
  public getRunResult(runId: string): FeedbackExperimentResult | undefined {
    return this.results.find((r) => r.runId === runId);
  }

  // Returns the execution state for the given run id.
  public getRunState(runId: string): FeedbackRunState | undefined {
    return this.feedbackRuns.get(runId);
  }

  // Summarizes successful/failed run counts and the average reward.
  public getSummary(): {
    readonly totalRuns: number;
    readonly successfulRuns: number;
    readonly failedRuns: number;
    readonly averageReward: number | null;
  } {
    const successful = this.results.filter((r) => r.status === 'success').length;
    const failed = this.results.filter((r) => r.status === 'failed').length;

    return {
      totalRuns: this.results.length,
      successfulRuns: successful,
      failedRuns: failed,
      averageReward: this.getAverageReward(),
    };
  }
}

// Builds a new FeedbackRunner and runs all feedback experiments.
export function runFeedbackExperiments(config: FeedbackRunnerConfig): Promise<FeedbackExperimentResult[]> {
  const runner = new FeedbackRunner(config);
  return runner.runAll();
}

// Finds a single feedback run in the manifest by id and runs it.
export function runSingleFeedbackRun(config: FeedbackRunnerConfig, runId: string): Promise<FeedbackExperimentResult> {
  const runner = new FeedbackRunner(config);
  const run = getRunById(runner.manifest, runId);
  if (!run || !isFeedbackRun(run)) {
    throw new Error(`Feedback run ${runId} not found in manifest`);
  }
  return runner.runSingleExperiment(run);
}
