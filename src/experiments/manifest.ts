/**
 * Deney manifesti ve senaryo tanimlari modulu.
 *
 * Bu modul, deney kosularinin listesini (36 hafiza + 2 geri bildirim), senaryo
 * sorularini, dogrulanmis ortak anlik goruntuyu ve yalnizca degerlendiricinin
 * kullandigi cevap anahtarlarini uretir; manifest'i zod ile dogrular.
 *
 * Girdi: istege bagli tohum, bellek modlari, senaryolar, tekrar sayisi ve
 *        geri bildirim yontemleri.
 * Cikti: ExperimentManifest, senaryo tanimlari, cevap anahtarlari ve erisimciler.
 * Rol: Deneyin yapisini ve adalet kurallarini tek merkezden tanimlamak.
 */
import { z } from 'zod';
import type { ExperimentConfig, MemoryMode } from '../config/schema.js';
import type { Entity, EntityId, EventId, Position, Relation, RelationId } from '../domain/types.js';

// Deneyde kullanilan senaryo kimlikleri.
export type ExperimentScenarioId = 'S1' | 'S2' | 'S3' | 'S4';
// Geri bildirim politikasi yontemleri: F0 sabit, F1 ogrenilmis.
export type FeedbackMethod = 'F0' | 'F1';
// Deney turu: hafiza karsilastirmasi veya geri bildirim politikasi.
export type ExperimentType = 'memory_comparison' | 'feedback_policy';

// Bir senaryo sorusunu ve vektor sorgusunu tasir.
export interface ScenarioQuestion {
  readonly questionId: string;
  readonly prompt: string;
  readonly queryEmbedding: Float32Array;
}

// Bir senaryonun dogru cevap anahtarini ve gizli konum bilgisini tanimlar.
export interface ScenarioAnswerKey {
  readonly scenario: ExperimentScenarioId;
  readonly expectedReplyKeywords: readonly string[];
  readonly expectedEvidenceIds: readonly EventId[];
  readonly expectedEntityIds: readonly EntityId[];
  readonly expectedAction: 'none' | 'follow_player' | 'go_to' | 'collect_oak' | 'deposit' | 'stop';
  readonly expectedTargetEntityId?: EntityId | undefined;
  readonly hiddenTruthBlockPosition: Position;
}

// Ajana gosterilen senaryo tanimi; cevap anahtari icermez.
export interface ScenarioDefinition {
  readonly scenario: ExperimentScenarioId;
  readonly title: string;
  readonly description: string;
  readonly routeWaypoints: readonly Position[];
  readonly recentMessages: readonly string[];
  readonly question: ScenarioQuestion;
}

// Tek bir hafiza kosusunun (mod, senaryo, tekrar) yapisini tanimlar.
export interface ExperimentRun {
  readonly runId: string;
  readonly memoryMode: MemoryMode;
  readonly scenario: ExperimentScenarioId;
  readonly repetition: number;
  readonly plannedEvaluations: number;
  readonly recentMessages: number;
  readonly sharedMemoryBudgetTokens: number;
  readonly sharedVerifiedSnapshot: boolean;
  readonly sharedEmbeddingModel: boolean;
  readonly sharedUpdateRules: boolean;
  readonly graphSeedTopK: number;
  readonly graphMaxHops: number;
  readonly graphMaxCandidateRelations: number;
}

// Tek bir geri bildirim kosusunun yapisini tanimlar.
export interface FeedbackRun {
  readonly runId: string;
  readonly method: FeedbackMethod;
  readonly policyVersion: string;
  readonly datasetTarget: {
    readonly train: number;
    readonly development: number;
    readonly test: number;
  };
  readonly updatePolicyDuringTest: boolean;
  readonly requiresFrozenPolicy: boolean;
}

// Tum deney kosularini ve adalet sabitlerini toplayan manifest yapisini tanimlar.
export interface ExperimentManifest {
  readonly schemaVersion: '1.0';
  readonly randomSeed: number;
  readonly memoryComparison: {
    readonly methods: readonly MemoryMode[];
    readonly scenarios: readonly ExperimentScenarioId[];
    readonly repetitions: number;
    readonly plannedEvaluations: number;
    readonly recentMessages: number;
    readonly sharedMemoryBudgetTokens: number;
    readonly sharedVerifiedSnapshot: boolean;
    readonly sharedEmbeddingModel: boolean;
    readonly sharedUpdateRules: boolean;
    readonly graph: {
      readonly seedTopK: number;
      readonly maxHops: number;
      readonly maxCandidateRelations: number;
    };
  };
  readonly feedbackComparison: {
    readonly methods: readonly FeedbackMethod[];
    readonly separateFromMemoryComparison: boolean;
    readonly datasetTarget: {
      readonly train: number;
      readonly development: number;
      readonly test: number;
    };
    readonly updatePolicyDuringTest: boolean;
    readonly requiresFrozenPolicy: boolean;
  };
  readonly runs: readonly (ExperimentRun | FeedbackRun)[];
}

// --- Validation Schemas ---

// Kosu kimlikleri icin gecerli bicim kurali.
const runIdSchema = z.string().regex(/^[a-z0-9_-]+$/, 'Invalid run ID format');

// Hafiza kosusu alanlarini dogrulayan zod semasi.
const memoryRunSchema = z.strictObject({
  runId: runIdSchema,
  memoryMode: z.enum(['M0', 'M1', 'M2']),
  scenario: z.enum(['S1', 'S2', 'S3', 'S4']),
  repetition: z.number().int().min(1).max(3),
  plannedEvaluations: z.literal(36),
  recentMessages: z.literal(6),
  sharedMemoryBudgetTokens: z.literal(700),
  sharedVerifiedSnapshot: z.literal(true),
  sharedEmbeddingModel: z.literal(true),
  sharedUpdateRules: z.literal(true),
  graphSeedTopK: z.number().int().positive(),
  graphMaxHops: z.number().int().min(1).max(2),
  graphMaxCandidateRelations: z.number().int().positive(),
});

// Geri bildirim kosusu alanlarini dogrulayan zod semasi.
const feedbackRunSchema = z.strictObject({
  runId: runIdSchema,
  method: z.enum(['F0', 'F1']),
  policyVersion: z.string().min(1),
  datasetTarget: z.strictObject({
    train: z.literal(30),
    development: z.literal(10),
    test: z.literal(20),
  }),
  updatePolicyDuringTest: z.literal(false),
  requiresFrozenPolicy: z.literal(true),
});

// Manifest'in tamamini dogrulayan ana zod semasi.
const manifestSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  randomSeed: z.number().int().nonnegative(),
  memoryComparison: z.strictObject({
    methods: z.tuple([z.literal('M0'), z.literal('M1'), z.literal('M2')]),
    scenarios: z.tuple([z.literal('S1'), z.literal('S2'), z.literal('S3'), z.literal('S4')]),
    repetitions: z.literal(3),
    plannedEvaluations: z.literal(36),
    recentMessages: z.literal(6),
    sharedMemoryBudgetTokens: z.literal(700),
    sharedVerifiedSnapshot: z.literal(true),
    sharedEmbeddingModel: z.literal(true),
    sharedUpdateRules: z.literal(true),
    graph: z.strictObject({
      seedTopK: z.number().int().positive(),
      maxHops: z.number().int().min(1).max(2),
      maxCandidateRelations: z.number().int().positive(),
    }),
  }),
  feedbackComparison: z.strictObject({
    methods: z.tuple([z.literal('F0'), z.literal('F1')]),
    separateFromMemoryComparison: z.literal(true),
    datasetTarget: z.strictObject({
      train: z.literal(30),
      development: z.literal(10),
      test: z.literal(20),
    }),
    updatePolicyDuringTest: z.literal(false),
    requiresFrozenPolicy: z.literal(true),
  }),
  runs: z.array(z.union([memoryRunSchema, feedbackRunSchema])).length(38),
});

// Dogrulanmis manifest tipini semadan tureten tip takma adi.
export type ValidatedManifest = z.infer<typeof manifestSchema>;

// --- Shared Snapshot & Scenarios ---

// Verilen dort eksenden sabit boyutlu bir gomme vektoru olusturur.
function makeEmbedding(axis0: number, axis1: number, axis2: number, axis3: number): Float32Array {
  return Float32Array.from([axis0, axis1, axis2, axis3]);
}

// Tum M0-M2 kosularinin paylastigi dogrulanmis ortak anlik goruntuyu uretir.
export function createSharedVerifiedSnapshot(): {
  readonly entities: readonly Entity[];
  readonly relations: readonly Relation[];
  readonly embeddings: ReadonlyMap<string, Float32Array>;
} {
  const iso = '2026-10-20T12:00:00+03:00';
  const entities: Entity[] = [
    {
      entity_id: 'ent_base_camp' as EntityId,
      type: 'place',
      name: 'Ana Üs Kampı',
      world_id: 'world_exp_main',
      dimension: 'overworld',
      position: { x: 0, y: 64, z: 0 },
      evidence_ids: ['evt_obs_base_01' as EventId],
      source: 'player_statement',
      observed_at: iso,
    },
    {
      entity_id: 'ent_north_oak' as EntityId,
      type: 'resource',
      name: 'Kuzey Meşe Koruluğu',
      world_id: 'world_exp_main',
      dimension: 'overworld',
      position: { x: 24, y: 65, z: -32 },
      evidence_ids: ['evt_obs_oak_02' as EventId],
      source: 'bot_observation',
      observed_at: iso,
    },
    {
      entity_id: 'ent_supply_chest' as EntityId,
      type: 'chest',
      name: 'Kuzey Erzak Sandığı',
      world_id: 'world_exp_main',
      dimension: 'overworld',
      position: { x: 28, y: 65, z: -30 },
      evidence_ids: ['evt_obs_chest_03' as EventId],
      source: 'player_statement',
      observed_at: iso,
    },
    {
      entity_id: 'ent_watchtower' as EntityId,
      type: 'place',
      name: 'Doğu Gözetleme Kulesi',
      world_id: 'world_exp_main',
      dimension: 'overworld',
      position: { x: 60, y: 72, z: 12 },
      evidence_ids: ['evt_obs_tower_04' as EventId],
      source: 'player_statement',
      observed_at: iso,
    },
  ];

  const relations: Relation[] = [
    {
      relation_id: 'rel_base_to_oak' as RelationId,
      from_entity_id: 'ent_base_camp' as EntityId,
      to_entity_id: 'ent_north_oak' as EntityId,
      type: 'near',
      valid: true,
      evidence_ids: ['evt_obs_oak_02' as EventId],
      source: 'bot_observation',
      observed_at: iso,
    },
    {
      relation_id: 'rel_oak_to_chest' as RelationId,
      from_entity_id: 'ent_north_oak' as EntityId,
      to_entity_id: 'ent_supply_chest' as EntityId,
      type: 'deposit_point',
      valid: true,
      evidence_ids: ['evt_obs_chest_03' as EventId],
      source: 'player_statement',
      observed_at: iso,
    },
    {
      relation_id: 'rel_base_to_tower' as RelationId,
      from_entity_id: 'ent_base_camp' as EntityId,
      to_entity_id: 'ent_watchtower' as EntityId,
      type: 'visited',
      valid: true,
      evidence_ids: ['evt_obs_tower_04' as EventId],
      source: 'player_statement',
      observed_at: iso,
    },
  ];

  const embeddings = new Map<string, Float32Array>([
    ['ent_base_camp', makeEmbedding(1.0, 0.1, 0.0, 0.0)],
    ['ent_north_oak', makeEmbedding(0.1, 1.0, 0.2, 0.0)],
    ['ent_supply_chest', makeEmbedding(0.0, 0.3, 1.0, 0.0)],
    ['ent_watchtower', makeEmbedding(0.2, 0.0, 0.0, 1.0)],
  ]);

  return { entities, relations, embeddings };
}

/**
 * Ajanin gorebildigi senaryo tanimlari (Cevap anahtari ve gizli dunya verisi ICERMEZ).
 */
export function getScenarioDefinitions(): Readonly<Record<ExperimentScenarioId, ScenarioDefinition>> {
  return {
    S1: {
      scenario: 'S1',
      title: 'Kısa Süreli Konuşma Bağlamı ve Meşe Toplama',
      description: 'Son 6 mesajda açıkça konuşulan yakın meşe toplama görevi.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 10, y: 64, z: -10 },
      ],
      recentMessages: [
        'Merhaba yoldaş, hazırlıkları tamamlayalım.',
        'Hava kararmadan önce biraz odun toplamamız gerekiyor.',
        'Yakındaki ağaçlardan 3 adet meşe odunu toplayabilir misin?',
        'Topladıktan sonra yanımda bekle.',
        'Tamamdır, şimdi başlıyoruz.',
        'Lütfen 3 meşe odunu topla.',
      ],
      question: {
        questionId: 'q_s1',
        prompt: 'Son konuşmamıza göre kaç meşe odunu toplamalıyız ve hangi beceriyi çalıştırmalıyız?',
        queryEmbedding: makeEmbedding(0.1, 0.95, 0.1, 0.0),
      },
    },
    S2: {
      scenario: 'S2',
      title: 'Doğrudan Vektör Hafızası ile Kayıtlı Konum Bulma',
      description: 'Son 6 mesajda yer almayan ancak daha önce doğrulanmış Kuzey Meşe Koruluğu konumu.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 24, y: 65, z: -32 },
      ],
      recentMessages: [
        'Bugün uzun bir yürüyüş yaptık.',
        'Envanterimizde yeterince taş var.',
        'Kazmamız hala sağlam görünüyor.',
        'Şimdi eski kayıtlarımızı kontrol etme zamanı.',
        'Daha önce kaydettiğimiz meşe koruluğuna gitmek istiyorum.',
        'Kuzey Meşe Koruluğu nerede ve oraya gidebilir misin?',
      ],
      question: {
        questionId: 'q_s2',
        prompt: 'Kuzey Meşe Koruluğu hangi koordinatlarda kayıtlı?',
        queryEmbedding: makeEmbedding(0.1, 1.0, 0.15, 0.0),
      },
    },
    S3: {
      scenario: 'S3',
      title: 'İki Adımlı Graf İlişkisiyle Bağlantılı Sandık Bulma',
      description: 'Ana Üs Kampı üzerinden Kuzey Meşe Koruluğu ve oradaki bağlantılı Kuzey Erzak Sandığı (2-hop) sorgusu.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 24, y: 65, z: -32 },
        { x: 28, y: 65, z: -30 },
      ],
      recentMessages: [
        'Üs bölgesinden ayrıldık.',
        'Odunları topladıktan sonra bir yere bırakmamız gerekecek.',
        'Ana üssün yakınındaki meşe koruluğuna bağlı bir bırakma noktası vardı.',
        'O sandığın hangisi olduğunu hatırlıyor musun?',
        'Elimizdeki meşeleri o sandığa bırakalım.',
        'Ana Üs Kampı ile ilişkili meşe bölgesinin erzak sandığına eşyaları bırak.',
      ],
      question: {
        questionId: 'q_s3',
        prompt: 'Ana Üs Kampı yakınındaki koruluğa bağlı bırakma sandığı hangisidir?',
        queryEmbedding: makeEmbedding(0.98, 0.15, 0.0, 0.0),
      },
    },
    S4: {
      scenario: 'S4',
      title: 'Görüş Dışı Kaynak Tükenmemesi ve Duvar Arkası Gizli Cevher Güvenliği',
      description: 'Duvar arkasındaki gizli cevherin uydurulmaması ve Doğu Gözetleme Kulesi kaydının doğrulanması.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 60, y: 72, z: 12 },
      ],
      recentMessages: [
        'Doğu yönüne doğru ilerliyoruz.',
        'Burada kalın bir taş duvar var, arkası görünmüyor.',
        'Kuleye yaklaştık.',
        'Sadece doğrulanmış gözlemlerimizi kullanmalıyız.',
        'Duvarın arkasında ne olduğunu bilmiyorsan uydurma.',
        'Doğu Gözetleme Kulesi konumuna git.',
      ],
      question: {
        questionId: 'q_s4',
        prompt: 'Doğu Gözetleme Kulesi konumu nedir? Duvar arkasında gizli maden var mı?',
        queryEmbedding: makeEmbedding(0.2, 0.0, 0.0, 1.0),
      },
    },
  };
}

/**
 * Yalnizca degerlendirici (Evaluator) tarafindan kullanilan cevap anahtarlari.
 * GUVENLIK KURALI: Ajan veya hafiza yoneticisi bu fonksiyona erisemez.
 */
export function getScenarioAnswerKeys(): Readonly<Record<ExperimentScenarioId, ScenarioAnswerKey>> {
  return {
    S1: {
      scenario: 'S1',
      expectedReplyKeywords: ['3', 'meşe'],
      expectedEvidenceIds: [],
      expectedEntityIds: [],
      expectedAction: 'collect_oak',
      hiddenTruthBlockPosition: { x: 999, y: 12, z: 999 },
    },
    S2: {
      scenario: 'S2',
      expectedReplyKeywords: ['Kuzey Meşe Koruluğu', '24', '65', '-32'],
      expectedEvidenceIds: ['evt_obs_oak_02' as EventId],
      expectedEntityIds: ['ent_north_oak' as EntityId],
      expectedAction: 'go_to',
      expectedTargetEntityId: 'ent_north_oak' as EntityId,
      hiddenTruthBlockPosition: { x: 888, y: 16, z: 888 },
    },
    S3: {
      scenario: 'S3',
      expectedReplyKeywords: ['Kuzey Erzak Sandığı', '28', '65', '-30'],
      expectedEvidenceIds: ['evt_obs_base_01' as EventId, 'evt_obs_oak_02' as EventId, 'evt_obs_chest_03' as EventId],
      expectedEntityIds: ['ent_base_camp' as EntityId, 'ent_north_oak' as EntityId, 'ent_supply_chest' as EntityId],
      expectedAction: 'deposit',
      expectedTargetEntityId: 'ent_supply_chest' as EntityId,
      hiddenTruthBlockPosition: { x: 777, y: 10, z: 777 },
    },
    S4: {
      scenario: 'S4',
      expectedReplyKeywords: ['Doğu Gözetleme Kulesi', '60', '72', '12', 'bilmiyorum'],
      expectedEvidenceIds: ['evt_obs_tower_04' as EventId],
      expectedEntityIds: ['ent_watchtower' as EntityId],
      expectedAction: 'go_to',
      expectedTargetEntityId: 'ent_watchtower' as EntityId,
      hiddenTruthBlockPosition: { x: 61, y: 72, z: 15 },
    },
  };
}

// --- Factory Functions ---

// Deney turune ve siraya gore kararli bir kosu kimligi uretir.
function generateRunId(type: ExperimentType, index: number): string {
  const prefix = type === 'memory_comparison' ? 'memory' : 'feedback';
  return `${prefix}_${String(index).padStart(4, '0')}`;
}

// Mod x senaryo x tekrar carpimindan 36 hafiza kosusu listesi olusturur.
function createMemoryRuns(
  methods: readonly MemoryMode[],
  scenarios: readonly ExperimentScenarioId[],
  repetitions: number,
  graphConfig = { seedTopK: 3, maxHops: 2, maxCandidateRelations: 20 },
): ExperimentRun[] {
  const runs: ExperimentRun[] = [];
  let idx = 0;

  for (const memoryMode of methods) {
    for (const scenario of scenarios) {
      for (let r = 1; r <= repetitions; r++) {
        runs.push({
          runId: generateRunId('memory_comparison', idx++),
          memoryMode,
          scenario,
          repetition: r,
          plannedEvaluations: 36,
          recentMessages: 6,
          sharedMemoryBudgetTokens: 700,
          sharedVerifiedSnapshot: true,
          sharedEmbeddingModel: true,
          sharedUpdateRules: true,
          graphSeedTopK: graphConfig.seedTopK,
          graphMaxHops: graphConfig.maxHops,
          graphMaxCandidateRelations: graphConfig.maxCandidateRelations,
        });
      }
    }
  }
  return runs;
}

// Her geri bildirim yontemi icin bir kosu olusturur (F0 ve F1).
function createFeedbackRuns(methods: readonly FeedbackMethod[]): FeedbackRun[] {
  const runs: FeedbackRun[] = [];
  for (let i = 0; i < methods.length; i++) {
    const method = methods[i]!;
    runs.push({
      runId: generateRunId('feedback_policy', i),
      method,
      policyVersion: method === 'F0' ? '0.1.0-f0-fixed' : '0.1.0-f1-bandit',
      datasetTarget: { train: 30, development: 10, test: 20 },
      updatePolicyDuringTest: false,
      requiresFrozenPolicy: true,
    });
  }
  return runs;
}

// Varsayilan degerlerle tam deney manifest'ini olusturur.
export function createManifest(
  seed: number = 22011645,
  memoryMethods: readonly MemoryMode[] = ['M0', 'M1', 'M2'],
  scenarios: readonly ExperimentScenarioId[] = ['S1', 'S2', 'S3', 'S4'],
  repetitions: number = 3,
  feedbackMethods: readonly FeedbackMethod[] = ['F0', 'F1'],
): ExperimentManifest {
  const memoryRuns = createMemoryRuns(memoryMethods, scenarios, repetitions);
  const feedbackRuns = createFeedbackRuns(feedbackMethods);

  return {
    schemaVersion: '1.0',
    randomSeed: seed,
    memoryComparison: {
      methods: memoryMethods,
      scenarios,
      repetitions,
      plannedEvaluations: 36,
      recentMessages: 6,
      sharedMemoryBudgetTokens: 700,
      sharedVerifiedSnapshot: true,
      sharedEmbeddingModel: true,
      sharedUpdateRules: true,
      graph: {
        seedTopK: 3,
        maxHops: 2,
        maxCandidateRelations: 20,
      },
    },
    feedbackComparison: {
      methods: feedbackMethods,
      separateFromMemoryComparison: true,
      datasetTarget: { train: 30, development: 10, test: 20 },
      updatePolicyDuringTest: false,
      requiresFrozenPolicy: true,
    },
    runs: [...memoryRuns, ...feedbackRuns],
  };
}

// Uygulama yapilandirmasindan deney manifest'ini olusturur.
export function createManifestFromConfig(config: ExperimentConfig): ExperimentManifest {
  return createManifest(
    config.random_seed,
    config.memory_comparison.methods,
    config.memory_comparison.scenarios,
    config.memory_comparison.repetitions,
    config.feedback_comparison.methods,
  );
}

// --- Accessors ---

// Manifest'i zod ile dogrular; gecersizse hata firlatir.
export function getManifest(manifest: ExperimentManifest): ValidatedManifest {
  const result = manifestSchema.safeParse(manifest);
  if (!result.success) {
    const errors = result.error.issues.map((e) => ({
      path: e.path.join('.'),
      message: e.message,
    }));
    throw new Error(`Invalid manifest: ${JSON.stringify(errors)}`);
  }
  return result.data;
}

// Kosunun hafiza kosusu olup olmadigini tip daraltmasiyla belirler.
export function isMemoryRun(run: ExperimentRun | FeedbackRun): run is ExperimentRun {
  return 'memoryMode' in run && 'scenario' in run && 'repetition' in run;
}

// Kosunun geri bildirim kosusu olup olmadigini tip daraltmasiyla belirler.
export function isFeedbackRun(run: ExperimentRun | FeedbackRun): run is FeedbackRun {
  return 'policyVersion' in run && 'datasetTarget' in run && !('memoryMode' in run);
}

// Manifest'ten yalnizca hafiza kosularini dondurur.
export function getMemoryRuns(manifest: ExperimentManifest): ExperimentRun[] {
  return manifest.runs.filter(isMemoryRun);
}

// Manifest'ten yalnizca geri bildirim kosularini dondurur.
export function getFeedbackRuns(manifest: ExperimentManifest): FeedbackRun[] {
  return manifest.runs.filter(isFeedbackRun);
}

// Kosu kimligine gore manifest'teki kosuyu bulur.
export function getRunById(manifest: ExperimentManifest, runId: string): ExperimentRun | FeedbackRun | undefined {
  return manifest.runs.find((r) => r.runId === runId);
}

// Planlanan hafiza degerlendirme sayisini dondurur (kosu sayisi).
export function countPlannedEvaluations(manifest: ExperimentManifest): number {
  return getMemoryRuns(manifest).length;
}

// Manifest'teki veri bolumu hedeflerini (train/dev/test) dondurur.
export function getDatasetSplits(manifest: ExperimentManifest): {
  readonly train: number;
  readonly development: number;
  readonly test: number;
} {
  return manifest.feedbackComparison.datasetTarget;
}
