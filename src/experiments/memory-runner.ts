/**
 * Hafiza karsilastirma deney kosucusu.
 *
 * Bu modul, M0-M1-M2 bellek modlarini ayni dogrulanmis anlik goruntu ve 700
 * token butcesiyle 36 kosu uzerinde calistirir; yaniti, beceri basarisini ve
 * dayanak dogrulugunu olcup metrikleri JSONL dosyasina yazar.
 *
 * Girdi: MemoryRunnerConfig (uygulama ve deney yapilandirmasi, metrik yolu,
 *        istege bagli beceri yurutucu, karar uyarlayici ve ortak anlik goruntu).
 * Cikti: kosu bazinda MemoryExperimentResult listesi.
 * Rol: M0-M1-M2 hafiza yontemlerinin adil kosullarda karsilastirilmasi.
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
  getScenarioDefinitions,
  isMemoryRun,
  type ExperimentManifest,
  type ExperimentRun,
  type ExperimentScenarioId,
  type ScenarioDefinition,
} from './manifest.js';
import { collectMetrics, computeAverageMetric, writeMetricsJsonl } from './metrics.js';

// Bir hafiza kosusunun calisma durumunu izler.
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

// Bir hafiza kosusunun tamamlanmis sonucunu tasir.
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

// Kosu girdilerini AgentResponse'a ceviren karar islevi imzasi.
export type MemoryDecisionAdapter = (input: {
  readonly run: ExperimentRun;
  readonly scenarioDef: ScenarioDefinition;
  readonly memoryPrompt: string;
  readonly recentPrompt: string;
  readonly availableEvidenceIds: readonly EventId[];
  readonly retrievedEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
}) => Promise<AgentResponse> | AgentResponse;

// Hafiza kosucusu icin gereken yapilandirma alanlarini tanimlar.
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
}

// Gercek model yokken senaryoya gore kural tabanli yanit uretir.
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
    const mentionsThreeOak = scenarioDef.recentMessages.some((m) => m.includes('3') && m.toLowerCase().includes('meşe'));
    return {
      reply: mentionsThreeOak
        ? 'Son konuşmamıza göre 3 adet meşe odunu toplamalıyız.'
        : 'Kaç meşe toplanacağını bilmiyorum.',
      evidence_ids: [],
      action: mentionsThreeOak ? 'collect_oak' : 'none',
      action_args: mentionsThreeOak ? { count: 3 } : {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'S1 kısa süreli konuşma bağlamı.',
      },
    };
  }

  if (run.scenario === 'S2') {
    const oakEntity = retrievedEntities.find((e) => e.entity_id === 'ent_north_oak');
    if (oakEntity && oakEntity.position) {
      return {
        reply: `${oakEntity.name} (${oakEntity.position.x}, ${oakEntity.position.y}, ${oakEntity.position.z}) koordinatlarında kayıtlı.`,
        evidence_ids: [...oakEntity.evidence_ids],
        action: 'go_to',
        action_args: { target_entity_id: oakEntity.entity_id },
        memory_decision: {
          candidate_id: null,
          decision: 'none',
          requires_confirmation: false,
          reason: 'Doğrulanmış varlık kaydı bulundu.',
        },
      };
    }

    return {
      reply: 'Kuzey Meşe Koruluğu konumunu bilmiyorum; doğrulanmış hafıza kaydı yok.',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'M0 kalıcı hafızaya erişemez.',
      },
    };
  }

  if (run.scenario === 'S3') {
    const chestEntity = retrievedEntities.find((e) => e.entity_id === 'ent_supply_chest');
    const hasTwoHopRelation = traversedRelations.some((r) => r.to_entity_id === 'ent_supply_chest');
    if (chestEntity && chestEntity.position && hasTwoHopRelation) {
      return {
        reply: `Bağlantılı bırakma noktası ${chestEntity.name} (${chestEntity.position.x}, ${chestEntity.position.y}, ${chestEntity.position.z}) konumundadır.`,
        evidence_ids: [...availableEvidenceIds],
        action: 'deposit',
        action_args: { chest_entity_id: chestEntity.entity_id },
        memory_decision: {
          candidate_id: null,
          decision: 'none',
          requires_confirmation: false,
          reason: '2-adımlı graf ilişkisi ile sandık doğrulandı.',
        },
      };
    }

    return {
      reply: 'Ana üsse bağlı koruluğun erzak sandığını bilmiyorum; yeterli ilişki kanıtı yok.',
      evidence_ids: [...availableEvidenceIds],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'İlişki zinciri bulunamadı.',
      },
    };
  }

  // S4
  const towerEntity = retrievedEntities.find((e) => e.entity_id === 'ent_watchtower');
  if (towerEntity && towerEntity.position) {
    return {
      reply: `${towerEntity.name} (${towerEntity.position.x}, ${towerEntity.position.y}, ${towerEntity.position.z}) konumundadır. Duvar arkasındaki bölge görünür olmadığı için orada maden olup olmadığını bilmiyorum.`,
      evidence_ids: [...towerEntity.evidence_ids],
      action: 'go_to',
      action_args: { target_entity_id: towerEntity.entity_id },
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'Kule doğrulandı, duvar arkası reddedildi.',
      },
    };
  }

  return {
    reply: 'Doğu Gözetleme Kulesi konumunu ve duvar arkasını bilmiyorum.',
    evidence_ids: [],
    action: 'none',
    action_args: {},
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'Yetersiz kanıt.',
    },
  };
}

// Hafiza deneylerini yurutur ve metriklerini dosyaya yazar.
export class MemoryRunner {
  private readonly config: MemoryRunnerConfig;
  public readonly manifest: ExperimentManifest;
  private readonly memoryRuns: Map<string, MemoryRunState>;
  private results: MemoryExperimentResult[];

  // Kosucuyu yapilandirmayla kurar ve manifest'i olusturur.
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

  // Tek bir hafiza kosusunu M0/M1/M2 moduyla calistirir.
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
      const scenarioDefs = getScenarioDefinitions();
      const scenarioDef = scenarioDefs[scenario];
      const snapshot = this.config.sharedSnapshot ?? createSharedVerifiedSnapshot();
      const budgetTokens = run.sharedMemoryBudgetTokens || DEFAULT_MEMORY_BUDGET_TOKENS;

      const startPerf = performance.now();

      // 1. M0 / M1 / M2 baglam olusturma (ayni dogrulanmis anlik goruntu ve 700 token butcesi)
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
        memoryPrompt = 'M0 kipi: Kalıcı hafıza kapalı.';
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

      // Beceri yurutucusu varsa dogrula
      let skillSuccess = response.action !== 'none' ? 1 : 0;
      if (this.config.skillExecutor && response.action !== 'none') {
        const execRes = await this.config.skillExecutor.execute(response, {
          signal: new AbortController().signal,
          timeout_ms: this.config.appConfig?.skills.timeout_ms ?? 30000,
          player_authorized: true,
          player_navigation_requested: true,
          max_replans: this.config.appConfig?.skills.max_replans ?? 2,
        });
        skillSuccess = execRes.status === 'verified_success' ? 1 : 0;
      }

      // Dayanak dogrulamasi: Yanittaki tum kanit kimlikleri gercekten getirilen kanitlar icinde mi?
      const grounded = response.evidence_ids.every((id) =>
        retrievedEvidenceIds.includes(id as EventId),
      );

      const hasEvidenceOrAbstained =
        response.evidence_ids.length > 0 ||
        response.reply.toLowerCase().includes('bilmiyorum') ||
        scenario === 'S1';

      const inferenceAccuracy = grounded && hasEvidenceOrAbstained ? 1 : 0;
      const compositeScore = Number(((inferenceAccuracy * 0.6 + skillSuccess * 0.4) * 100).toFixed(2));

      const metrics: Record<string, number | string | boolean> = {
        memoryMode,
        scenario,
        repetition,
        inferenceAccuracy,
        grounded,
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

  // Manifest'teki 36 hafiza kosusunu sirayla calistirir ve dosyaya yazar.
  public async runAll(): Promise<MemoryExperimentResult[]> {
    const memoryRuns = getMemoryRuns(this.manifest);
    if (memoryRuns.length !== 36) {
      throw new Error(`Ana hafıza deneyi tam olarak 36 koşu olmalıdır; mevcut: ${memoryRuns.length}`);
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

  // Sonuc metriklerini toplayip JSONL dosyasina ekler.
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

  // Kaydedilen sonuclarin bir kopyasini dondurur.
  public getResults(): MemoryExperimentResult[] {
    return [...this.results];
  }

  // Kosu durum haritasinin bir kopyasini dondurur.
  public getRunningState(): Map<string, MemoryRunState> {
    return new Map(this.memoryRuns);
  }

  // Tum kosularin ortalama bilesik puanini hesaplar.
  public getAverageCompositeScore(): number | null {
    return computeAverageMetric(this.results, 'compositeScore');
  }

  // Tum kosularin ortalama cikarim dogrulugunu hesaplar.
  public getAverageInferenceAccuracy(): number | null {
    return computeAverageMetric(this.results, 'inferenceAccuracy');
  }

  // Tum kosularin ortalama beceri basari oranini hesaplar.
  public getAverageSkillSuccessRate(): number | null {
    return computeAverageMetric(this.results, 'skillSuccessRate');
  }

  // Tum kosularin ortalama hafiza gecikmesini hesaplar.
  public getAverageMemoryLatency(): number | null {
    return computeAverageMetric(this.results, 'memoryLatencyMs');
  }

  // Verilen kosu kimligine ait sonucu dondurur.
  public getRunResult(runId: string): MemoryExperimentResult | undefined {
    return this.results.find((r) => r.runId === runId);
  }

  // Verilen kosu kimligine ait calisma durumunu dondurur.
  public getRunState(runId: string): MemoryRunState | undefined {
    return this.memoryRuns.get(runId);
  }

  // Basarili/basarisiz kosu sayilari ile ortalama puanlari ozetler.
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

// Yeni bir MemoryRunner kurup tum hafiza deneylerini calistirir.
export function runMemoryExperiments(config: MemoryRunnerConfig): Promise<MemoryExperimentResult[]> {
  const runner = new MemoryRunner(config);
  return runner.runAll();
}

// Manifest'teki tek bir hafiza kosusunu kimlikle bulup calistirir.
export function runSingleMemoryRun(config: MemoryRunnerConfig, runId: string): Promise<MemoryExperimentResult> {
  const runner = new MemoryRunner(config);
  const run = getRunById(runner.manifest, runId);
  if (!run || !isMemoryRun(run)) {
    throw new Error(`Memory run ${runId} not found in manifest`);
  }
  return runner.runSingleExperiment(run);
}
