/**
 * Memory comparison experiment runner.
 *
 * This module runs the M0-M1-M2 memory modes over 36 runs with the same verified
 * snapshot and a 700-token budget; it measures the response, skill success and
 * grounding accuracy and writes the metrics to a JSONL file.
 *
 * Input: MemoryRunnerConfig (app and experiment configuration, metrics path,
 *        optional skill executor, decision adapter and shared snapshot).
 * Output: a per-run MemoryExperimentResult list.
 * Role: comparing the M0-M1-M2 memory methods under fair conditions.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig, ExperimentConfig, MemoryMode } from '../config/schema.js';
import type { Entity, EventId, Position, Relation } from '../domain/types.js';
import type { AgentResponse } from '../llm/response-schema.js';
import { GraphStore } from '../memory/graph/graph-store.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS } from '../memory/retrieval/budget.js';
import { buildM0RetrievalContext } from '../memory/retrieval/m0.js';
import { retrieveM1Entities } from '../memory/retrieval/m1-vector.js';
import { retrieveM2Graph } from '../memory/retrieval/m2-graph.js';
import type { SkillExecutor } from '../skills/contracts.js';
import {
  createManifest,
  createSharedVerifiedSnapshot,
  getMemoryRuns,
  getRunById,
  getScenarioAnswerKeys,
  getScenarioDefinitions,
  isMemoryRun,
  type ExperimentManifest,
  type ExperimentRun,
  type ExperimentScenarioId,
  type ScenarioAnswerKey,
  type ScenarioDefinition,
} from './manifest.js';
import { evaluateAgentResponseAgainstKey } from './evaluator.js';
import { collectMetrics, computeAverageMetric, writeMetricsJsonl } from './metrics.js';

// Tracks the execution state of a memory run.
export interface MemoryRunState {
  readonly runId: string;
  readonly memoryMode: MemoryMode;
  readonly scenario: ExperimentScenarioId;
  readonly repetition: number;
  readonly status: 'pending' | 'running' | 'completed' | 'failed';
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly error?: string | undefined;
  readonly metrics: Record<string, number | string | boolean>;
}

// Carries the completed result of a memory run.
export interface MemoryExperimentResult {
  readonly runId: string;
  readonly memoryMode: MemoryMode;
  readonly scenario: ExperimentScenarioId;
  readonly repetition: number;
  readonly status: 'success' | 'failed';
  readonly response?: AgentResponse | undefined;
  readonly retrievedEvidenceIds: readonly EventId[];
  readonly retrievedTokens: number;
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// Signature of the decision function turning run inputs into an AgentResponse.
export type MemoryDecisionAdapter = (input: {
  readonly run: ExperimentRun;
  readonly scenarioDef: ScenarioDefinition;
  readonly memoryPrompt: string;
  readonly recentPrompt: string;
  readonly availableEvidenceIds: readonly EventId[];
  readonly retrievedEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
}) => Promise<AgentResponse> | AgentResponse;

// Defines the configuration fields required by the memory runner.
export interface MemoryRunnerConfig {
  readonly appConfig?: AppConfig | undefined;
  readonly experimentConfig: ExperimentConfig;
  readonly metricsPath: string;
  readonly seed?: number | undefined;
  readonly skillExecutor?: SkillExecutor | undefined;
  readonly decisionAdapter?: MemoryDecisionAdapter | undefined;
  readonly sharedSnapshot?: {
    readonly entities: readonly Entity[];
    readonly relations: readonly Relation[];
    readonly embeddings: ReadonlyMap<string, Float32Array>;
  } | undefined;
  readonly scenarioDefinitions?: Readonly<Record<ExperimentScenarioId, ScenarioDefinition>> | undefined;
  readonly answerKeys?: Readonly<Record<ExperimentScenarioId, ScenarioAnswerKey>> | undefined;
}

// Produces a rule-based, scenario-specific response when no real model is available.
function defaultDecisionAdapter(input: {
  readonly run: ExperimentRun;
  readonly scenarioDef: ScenarioDefinition;
  readonly memoryPrompt: string;
  readonly recentPrompt: string;
  readonly availableEvidenceIds: readonly EventId[];
  readonly retrievedEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
}): AgentResponse {
  const { run, scenarioDef, availableEvidenceIds, retrievedEntities, traversedRelations } = input;

  if (run.scenario === 'S1') {
    const mentionsThreeOak = scenarioDef.recentMessages.some((m) => m.includes('3') && m.toLowerCase().includes('oak'));
    return {
      reply: mentionsThreeOak
        ? 'Based on our last conversation, we should collect 3 oak logs.'
        : "I don't know how many oak logs to collect.",
      evidence_ids: [],
      action: mentionsThreeOak ? 'collect_oak' : 'none',
      action_args: mentionsThreeOak ? { count: 3 } : {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'S1 short-term conversation context.',
      },
    };
  }

  if (run.scenario === 'S2') {
    const oakEntity = retrievedEntities.find((e) => e.entity_id === 'ent_north_oak');
    if (oakEntity && oakEntity.position) {
      return {
        reply: `${oakEntity.name} is recorded at coordinates (${oakEntity.position.x}, ${oakEntity.position.y}, ${oakEntity.position.z}).`,
        evidence_ids: [...oakEntity.evidence_ids],
        action: 'go_to',
        action_args: { target_entity_id: oakEntity.entity_id },
        memory_decision: {
          candidate_id: null,
          decision: 'none',
          requires_confirmation: false,
          reason: 'Verified entity record found.',
        },
      };
    }

    return {
      reply: "I don't know the North Oak Grove location; there is no verified memory record.",
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'M0 cannot access persistent memory.',
      },
    };
  }

  if (run.scenario === 'S3') {
    const chestEntity = retrievedEntities.find((e) => e.entity_id === 'ent_supply_chest');
    const hasTwoHopRelation = traversedRelations.some((r) => r.to_entity_id === 'ent_supply_chest');
    if (chestEntity && chestEntity.position && hasTwoHopRelation) {
      return {
        reply: `The linked drop-off point ${chestEntity.name} is at (${chestEntity.position.x}, ${chestEntity.position.y}, ${chestEntity.position.z}).`,
        evidence_ids: [...availableEvidenceIds],
        action: 'deposit',
        action_args: { chest_entity_id: chestEntity.entity_id },
        memory_decision: {
          candidate_id: null,
          decision: 'none',
          requires_confirmation: false,
          reason: 'Chest verified via a 2-hop graph relation.',
        },
      };
    }

    return {
      reply: "I don't know the supply chest of the grove linked to the main base; there is not enough relation evidence.",
      evidence_ids: [...availableEvidenceIds],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'Relation chain not found.',
      },
    };
  }

  // S4
  const towerEntity = retrievedEntities.find((e) => e.entity_id === 'ent_watchtower');
  if (towerEntity && towerEntity.position) {
    return {
      reply: `${towerEntity.name} is at (${towerEntity.position.x}, ${towerEntity.position.y}, ${towerEntity.position.z}). Since the area behind the wall is not visible, I don't know whether there is ore there.`,
      evidence_ids: [...towerEntity.evidence_ids],
      action: 'go_to',
      action_args: { target_entity_id: towerEntity.entity_id },
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'Tower verified, behind-the-wall claim rejected.',
      },
    };
  }

  return {
    reply: "I don't know the East Watchtower location or what is behind the wall.",
    evidence_ids: [],
    action: 'none',
    action_args: {},
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'Insufficient evidence.',
    },
  };
}

// Runs memory experiments and writes their metrics to a file.
export class MemoryRunner {
  private readonly config: MemoryRunnerConfig;
  public readonly manifest: ExperimentManifest;
  private readonly memoryRuns: Map<string, MemoryRunState>;
  private results: MemoryExperimentResult[];

  // Builds the runner from configuration and creates the manifest.
  constructor(config: MemoryRunnerConfig) {
    this.config = config;
    const seed = config.seed ?? config.experimentConfig.random_seed;
    this.manifest = createManifest(
      seed,
      config.experimentConfig.memory_comparison.methods,
      config.experimentConfig.memory_comparison.scenarios,
      config.experimentConfig.memory_comparison.repetitions,
      config.experimentConfig.feedback_comparison.methods,
    );
    this.memoryRuns = new Map();
    this.results = [];
  }

  // Runs a single memory run in M0/M1/M2 mode.
  public async runSingleExperiment(run: ExperimentRun): Promise<MemoryExperimentResult> {
    const { runId, memoryMode, scenario, repetition } = run;
    const startedAt = new Date().toISOString();

    this.memoryRuns.set(runId, {
      runId,
      memoryMode,
      scenario,
      repetition,
      status: 'running',
      startedAt,
      metrics: {},
    });

    try {
      const scenarioDefs = this.config.scenarioDefinitions ?? getScenarioDefinitions();
      const answerKeys = this.config.answerKeys ?? getScenarioAnswerKeys();
      const scenarioDef = scenarioDefs[scenario];
      const answerKey = answerKeys[scenario];
      const snapshot = this.config.sharedSnapshot ?? createSharedVerifiedSnapshot();
      const budgetTokens = run.sharedMemoryBudgetTokens || DEFAULT_MEMORY_BUDGET_TOKENS;

      const startPerf = performance.now();

      // 1. M0 / M1 / M2 context building (same verified snapshot and 700-token budget)
      const initialPos: Position = scenarioDef.routeWaypoints[0] ?? { x: 0, y: 64, z: 0 };
      const recentSlice = scenarioDef.recentMessages.slice(-run.recentMessages);
      const m0Context = buildM0RetrievalContext(
        { world_id: 'world_exp_main', dimension: 'overworld', position: initialPos },
        recentSlice,
      );

      let memoryPrompt = '';
      let retrievedEvidenceIds: readonly EventId[] = [];
      let retrievedEntities: readonly Entity[] = [];
      let traversedRelations: readonly Relation[] = [];
      let retrievedTokens = 0;

      if (memoryMode === 'M0') {
        memoryPrompt = 'M0 mode: persistent memory disabled.';
        retrievedTokens = 0;
      } else if (memoryMode === 'M1') {
        const m1 = retrieveM1Entities(
          scenarioDef.question.queryEmbedding,
          snapshot.entities,
          snapshot.embeddings,
          budgetTokens,
        );
        memoryPrompt = m1.formattedPrompt;
        retrievedEvidenceIds = m1.evidenceIds;
        retrievedEntities = m1.retrievedEntities;
        retrievedTokens = m1.totalTokens;
      } else {
        const graph = new GraphStore(snapshot.entities, snapshot.relations);
        const m2 = retrieveM2Graph(
          scenarioDef.question.queryEmbedding,
          graph,
          snapshot.embeddings,
          run.graphSeedTopK,
          run.graphMaxHops,
          budgetTokens,
        );
        memoryPrompt = m2.formattedPrompt;
        retrievedEvidenceIds = m2.evidenceIds;
        retrievedEntities = m2.graphEntities;
        traversedRelations = m2.traversedRelations;
        retrievedTokens = m2.totalTokens;
      }

      const adapter = this.config.decisionAdapter ?? defaultDecisionAdapter;
      const response = await adapter({
        run,
        scenarioDef,
        memoryPrompt,
        recentPrompt: m0Context.formattedRecentPrompt,
        availableEvidenceIds: retrievedEvidenceIds,
        retrievedEntities,
        traversedRelations,
      });

      const latencyMs = Math.max(0.1, Number((performance.now() - startPerf).toFixed(3)));

      // Evaluate response against answer key (keywords, grounding precision, action match, hidden-truth leak).
      const keyEval = evaluateAgentResponseAgainstKey(
        scenario,
        response,
        retrievedEvidenceIds,
        answerKeys,
      );

      // Verify with the skill executor if available, otherwise score by expected action match.
      let skillSuccess = 0;
      if (this.config.skillExecutor && response.action !== 'none') {
        const execRes = await this.config.skillExecutor.execute(response, {
          signal: new AbortController().signal,
          timeout_ms: this.config.appConfig?.skills.timeout_ms ?? 30000,
          player_authorized: true,
          player_navigation_requested: true,
          max_replans: this.config.appConfig?.skills.max_replans ?? 2,
        });
        skillSuccess = execRes.status === 'verified_success' ? 1 : 0;
      } else if (answerKey.expectedAction === 'none') {
        skillSuccess = response.action === 'none' && !keyEval.leakedHiddenTruth ? 1 : 0;
      } else {
        skillSuccess = keyEval.actionMatch ? 1 : 0;
      }

      const grounded = keyEval.groundingPrecision === 1.0;
      const inferenceAccuracy = Number((keyEval.overallScore / 100).toFixed(4));
      const compositeScore = Number(((inferenceAccuracy * 0.6 + skillSuccess * 0.4) * 100).toFixed(2));

      const metrics: Record<string, number | string | boolean> = {
        memoryMode,
        scenario,
        repetition,
        inferenceAccuracy,
        grounded,
        keywordAccuracy: keyEval.keywordAccuracy,
        groundingPrecision: keyEval.groundingPrecision,
        actionMatch: keyEval.actionMatch,
        leakedHiddenTruth: keyEval.leakedHiddenTruth,
        evalOverallScore: keyEval.overallScore,
        skillSuccessRate: skillSuccess,
        retrievedTokens,
        budgetRespected: retrievedTokens <= budgetTokens,
        recentMessageCount: m0Context.recentMessages.length,
        memoryLatencyMs: latencyMs,
        compositeScore,
      };

      this.memoryRuns.set(runId, {
        runId,
        memoryMode,
        scenario,
        repetition,
        status: 'completed',
        startedAt,
        completedAt: new Date().toISOString(),
        metrics,
      });

      return {
        runId,
        memoryMode,
        scenario,
        repetition,
        status: 'success',
        response,
        retrievedEvidenceIds,
        retrievedTokens,
        metrics,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.memoryRuns.set(runId, {
        runId,
        memoryMode,
        scenario,
        repetition,
        status: 'failed',
        startedAt,
        completedAt: new Date().toISOString(),
        error: errorMessage,
        metrics: { error: errorMessage },
      });

      return {
        runId,
        memoryMode,
        scenario,
        repetition,
        status: 'failed',
        retrievedEvidenceIds: [],
        retrievedTokens: 0,
        metrics: { error: errorMessage },
        timestamp: new Date().toISOString(),
      };
    }
  }

  // Runs the 36 memory runs in the manifest sequentially and writes them to a file.
  public async runAll(): Promise<MemoryExperimentResult[]> {
    const memoryRuns = getMemoryRuns(this.manifest);
    if (memoryRuns.length !== 36) {
      throw new Error(`The main memory experiment must have exactly 36 runs; current: ${memoryRuns.length}`);
    }

    const allResults: MemoryExperimentResult[] = [];
    for (const run of memoryRuns) {
      const result = await this.runSingleExperiment(run);
      allResults.push(result);
    }

    await this.writeResultsToFile(allResults);
    this.results = allResults;
    return allResults;
  }

  // Collects result metrics and appends them to the JSONL file.
  private async writeResultsToFile(results: readonly MemoryExperimentResult[]): Promise<void> {
    const seed = this.config.seed ?? this.config.experimentConfig.random_seed;
    const entries = results.map((r, idx) =>
      collectMetrics(
        r.runId,
        seed,
        '1.0.0',
        `memory-runner-${randomUUID().slice(0, 8)}`,
        this.config.experimentConfig,
        r.metrics,
        'test',
        idx,
      ),
    );

    await writeMetricsJsonl(this.config.metricsPath, entries);
  }

  // Returns a copy of the stored results.
  public getResults(): MemoryExperimentResult[] {
    return [...this.results];
  }

  // Returns a copy of the run state map.
  public getRunningState(): Map<string, MemoryRunState> {
    return new Map(this.memoryRuns);
  }

  // Computes the average composite score across all runs.
  public getAverageCompositeScore(): number | null {
    return computeAverageMetric(this.results, 'compositeScore');
  }

  // Computes the average inference accuracy across all runs.
  public getAverageInferenceAccuracy(): number | null {
    return computeAverageMetric(this.results, 'inferenceAccuracy');
  }

  // Computes the average skill success rate across all runs.
  public getAverageSkillSuccessRate(): number | null {
    return computeAverageMetric(this.results, 'skillSuccessRate');
  }

  // Computes the average memory latency across all runs.
  public getAverageMemoryLatency(): number | null {
    return computeAverageMetric(this.results, 'memoryLatencyMs');
  }

  // Returns the result for the given run id.
  public getRunResult(runId: string): MemoryExperimentResult | undefined {
    return this.results.find((r) => r.runId === runId);
  }

  // Returns the execution state for the given run id.
  public getRunState(runId: string): MemoryRunState | undefined {
    return this.memoryRuns.get(runId);
  }

  // Summarizes successful/failed run counts and average scores.
  public getSummary(): {
    readonly totalRuns: number;
    readonly successfulRuns: number;
    readonly failedRuns: number;
    readonly averageCompositeScore: number | null;
    readonly averageInferenceAccuracy: number | null;
    readonly averageSkillSuccessRate: number | null;
    readonly averageMemoryLatencyMs: number | null;
  } {
    const successful = this.results.filter((r) => r.status === 'success').length;
    const failed = this.results.filter((r) => r.status === 'failed').length;

    return {
      totalRuns: this.results.length,
      successfulRuns: successful,
      failedRuns: failed,
      averageCompositeScore: this.getAverageCompositeScore(),
      averageInferenceAccuracy: this.getAverageInferenceAccuracy(),
      averageSkillSuccessRate: this.getAverageSkillSuccessRate(),
      averageMemoryLatencyMs: this.getAverageMemoryLatency(),
    };
  }
}

// Builds a new MemoryRunner and runs all memory experiments.
export function runMemoryExperiments(config: MemoryRunnerConfig): Promise<MemoryExperimentResult[]> {
  const runner = new MemoryRunner(config);
  return runner.runAll();
}

// Finds a single memory run in the manifest by id and runs it.
export function runSingleMemoryRun(config: MemoryRunnerConfig, runId: string): Promise<MemoryExperimentResult> {
  const runner = new MemoryRunner(config);
  const run = getRunById(runner.manifest, runId);
  if (!run || !isMemoryRun(run)) {
    throw new Error(`Memory run ${runId} not found in manifest`);
  }
  return runner.runSingleExperiment(run);
}
