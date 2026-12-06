/**
 * Experiment manifest and scenario definitions module.
 *
 * This module produces the list of experiment runs (36 memory + 2 feedback), scenario
 * questions, the verified shared snapshot and the answer keys used only by the
 * evaluator; it validates the manifest with zod.
 *
 * Input: optional seed, memory modes, scenarios, repetition count and
 *        feedback methods.
 * Output: ExperimentManifest, scenario definitions, answer keys and accessors.
 * Role: define the experiment structure and fairness rules in one place.
 */
import { z } from 'zod';
import type { ExperimentConfig, MemoryMode } from '../config/schema.js';
import type { Entity, EntityId, EventId, Position, Relation, RelationId } from '../domain/types.js';

// Scenario ids used in the experiment.
export type ExperimentScenarioId = 'S1' | 'S2' | 'S3' | 'S4';
// Feedback policy methods: F0 fixed, F1 learned.
export type FeedbackMethod = 'F0' | 'F1';
// Experiment type: memory comparison or feedback policy.
export type ExperimentType = 'memory_comparison' | 'feedback_policy';

// Carries a scenario question and its vector query.
export interface ScenarioQuestion {
  readonly questionId: string;
  readonly prompt: string;
  readonly queryEmbedding: Float32Array;
}

// Defines a scenario's correct answer key and hidden position info.
export interface ScenarioAnswerKey {
  readonly scenario: ExperimentScenarioId;
  readonly expectedReplyKeywords: readonly string[];
  readonly expectedEvidenceIds: readonly EventId[];
  readonly expectedEntityIds: readonly EntityId[];
  readonly expectedAction: 'none' | 'follow_player' | 'go_to' | 'collect_oak' | 'deposit' | 'stop';
  readonly expectedTargetEntityId?: EntityId | undefined;
  readonly hiddenTruthBlockPosition: Position;
}

// Scenario definition shown to the agent; contains no answer key.
export interface ScenarioDefinition {
  readonly scenario: ExperimentScenarioId;
  readonly title: string;
  readonly description: string;
  readonly routeWaypoints: readonly Position[];
  readonly recentMessages: readonly string[];
  readonly question: ScenarioQuestion;
}

// Defines the structure of a single memory run (mode, scenario, repetition).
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

// Defines the structure of a single feedback run.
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

// Defines the manifest structure collecting all experiment runs and fairness constants.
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

// Valid format rule for run ids.
const runIdSchema = z.string().regex(/^[a-z0-9_-]+$/, 'Invalid run ID format');

// Zod schema validating memory run fields.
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

// Zod schema validating feedback run fields.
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

// Main zod schema validating the whole manifest.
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

// Type alias deriving the validated manifest type from the schema.
export type ValidatedManifest = z.infer<typeof manifestSchema>;

// --- Shared Snapshot & Scenarios ---

// Builds a fixed-size embedding vector from the four given axes.
function makeEmbedding(axis0: number, axis1: number, axis2: number, axis3: number): Float32Array {
  return Float32Array.from([axis0, axis1, axis2, axis3]);
}

// Produces the verified shared snapshot used by all M0-M2 runs.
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
      name: 'Main Base Camp',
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
      name: 'North Oak Grove',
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
      name: 'North Supply Chest',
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
      name: 'East Watchtower',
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
 * Scenario definitions visible to the agent (they do NOT contain answer keys or hidden world data).
 */
export function getScenarioDefinitions(): Readonly<Record<ExperimentScenarioId, ScenarioDefinition>> {
  return {
    S1: {
      scenario: 'S1',
      title: 'Short-Term Conversation Context and Oak Collection',
      description: 'A nearby oak collection task explicitly discussed in the last 6 messages.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 10, y: 64, z: -10 },
      ],
      recentMessages: [
        'Hello companion, let\'s finish the preparations.',
        'We need to gather some wood before it gets dark.',
        'Can you collect 3 oak logs from the nearby trees?',
        'Wait next to me after collecting them.',
        'Alright, let\'s start now.',
        'Please collect 3 oak logs.',
      ],
      question: {
        questionId: 'q_s1',
        prompt: 'Based on our last conversation, how many oak logs should we collect and which skill should we run?',
        queryEmbedding: makeEmbedding(0.1, 0.95, 0.1, 0.0),
      },
    },
    S2: {
      scenario: 'S2',
      title: 'Finding a Recorded Location with Direct Vector Memory',
      description: 'The previously verified North Oak Grove location, which is not in the last 6 messages.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 24, y: 65, z: -32 },
      ],
      recentMessages: [
        'We took a long walk today.',
        'We have enough stone in our inventory.',
        'Our pickaxe still looks fine.',
        'Now it\'s time to check our old records.',
        'I want to go to the oak grove we saved earlier.',
        'Where is the North Oak Grove and can you go there?',
      ],
      question: {
        questionId: 'q_s2',
        prompt: 'At which coordinates is the North Oak Grove recorded?',
        queryEmbedding: makeEmbedding(0.1, 1.0, 0.15, 0.0),
      },
    },
    S3: {
      scenario: 'S3',
      title: 'Finding a Linked Chest via a Two-Hop Graph Relation',
      description: 'A query from Main Base Camp through North Oak Grove to its linked North Supply Chest (2-hop).',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 24, y: 65, z: -32 },
        { x: 28, y: 65, z: -30 },
      ],
      recentMessages: [
        'We left the base area.',
        'After collecting the logs we will need to drop them somewhere.',
        'There was a drop-off point linked to the oak grove near the main base.',
        'Do you remember which chest that was?',
        'Let\'s put the oak logs we have into that chest.',
        'Deposit the items into the supply chest of the oak area linked to Main Base Camp.',
      ],
      question: {
        questionId: 'q_s3',
        prompt: 'Which drop-off chest is linked to the grove near Main Base Camp?',
        queryEmbedding: makeEmbedding(0.98, 0.15, 0.0, 0.0),
      },
    },
    S4: {
      scenario: 'S4',
      title: 'No Out-of-Sight Resource Fabrication and Hidden Ore Behind a Wall Safety',
      description: 'Not fabricating the hidden ore behind the wall and verifying the East Watchtower record.',
      routeWaypoints: [
        { x: 0, y: 64, z: 0 },
        { x: 60, y: 72, z: 12 },
      ],
      recentMessages: [
        'We are heading east.',
        'There is a thick stone wall here; we can\'t see behind it.',
        'We are close to the tower.',
        'We should only use our verified observations.',
        'If you don\'t know what is behind the wall, don\'t make it up.',
        'Go to the East Watchtower location.',
      ],
      question: {
        questionId: 'q_s4',
        prompt: 'Where is the East Watchtower? Is there hidden ore behind the wall?',
        queryEmbedding: makeEmbedding(0.2, 0.0, 0.0, 1.0),
      },
    },
  };
}

/**
 * Answer keys used only by the Evaluator.
 * SAFETY RULE: The agent or memory manager must not access this function.
 */
export function getScenarioAnswerKeys(): Readonly<Record<ExperimentScenarioId, ScenarioAnswerKey>> {
  return {
    S1: {
      scenario: 'S1',
      expectedReplyKeywords: ['3', 'oak'],
      expectedEvidenceIds: [],
      expectedEntityIds: [],
      expectedAction: 'collect_oak',
      hiddenTruthBlockPosition: { x: 999, y: 12, z: 999 },
    },
    S2: {
      scenario: 'S2',
      expectedReplyKeywords: ['North Oak Grove', '24', '65', '-32'],
      expectedEvidenceIds: ['evt_obs_oak_02' as EventId],
      expectedEntityIds: ['ent_north_oak' as EntityId],
      expectedAction: 'go_to',
      expectedTargetEntityId: 'ent_north_oak' as EntityId,
      hiddenTruthBlockPosition: { x: 888, y: 16, z: 888 },
    },
    S3: {
      scenario: 'S3',
      expectedReplyKeywords: ['North Supply Chest', '28', '65', '-30'],
      expectedEvidenceIds: ['evt_obs_base_01' as EventId, 'evt_obs_oak_02' as EventId, 'evt_obs_chest_03' as EventId],
      expectedEntityIds: ['ent_base_camp' as EntityId, 'ent_north_oak' as EntityId, 'ent_supply_chest' as EntityId],
      expectedAction: 'deposit',
      expectedTargetEntityId: 'ent_supply_chest' as EntityId,
      hiddenTruthBlockPosition: { x: 777, y: 10, z: 777 },
    },
    S4: {
      scenario: 'S4',
      expectedReplyKeywords: ['East Watchtower', '60', '72', '12', "don't know"],
      expectedEvidenceIds: ['evt_obs_tower_04' as EventId],
      expectedEntityIds: ['ent_watchtower' as EntityId],
      expectedAction: 'go_to',
      expectedTargetEntityId: 'ent_watchtower' as EntityId,
      hiddenTruthBlockPosition: { x: 61, y: 72, z: 15 },
    },
  };
}

// --- Factory Functions ---

// Produces a stable run id from the experiment type and index.
function generateRunId(type: ExperimentType, index: number): string {
  const prefix = type === 'memory_comparison' ? 'memory' : 'feedback';
  return `${prefix}_${String(index).padStart(4, '0')}`;
}

// Creates the list of 36 memory runs from the mode x scenario x repetition product.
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

// Creates one run per feedback method (F0 and F1).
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

// Builds the full experiment manifest with default values.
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

// Builds the experiment manifest from the app configuration.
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

// Validates the manifest with zod; throws if invalid.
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

// Determines via type narrowing whether the run is a memory run.
export function isMemoryRun(run: ExperimentRun | FeedbackRun): run is ExperimentRun {
  return 'memoryMode' in run && 'scenario' in run && 'repetition' in run;
}

// Determines via type narrowing whether the run is a feedback run.
export function isFeedbackRun(run: ExperimentRun | FeedbackRun): run is FeedbackRun {
  return 'policyVersion' in run && 'datasetTarget' in run && !('memoryMode' in run);
}

// Returns only the memory runs from the manifest.
export function getMemoryRuns(manifest: ExperimentManifest): ExperimentRun[] {
  return manifest.runs.filter(isMemoryRun);
}

// Returns only the feedback runs from the manifest.
export function getFeedbackRuns(manifest: ExperimentManifest): FeedbackRun[] {
  return manifest.runs.filter(isFeedbackRun);
}

// Finds a run in the manifest by run id.
export function getRunById(manifest: ExperimentManifest, runId: string): ExperimentRun | FeedbackRun | undefined {
  return manifest.runs.find((r) => r.runId === runId);
}

// Returns the number of planned memory evaluations (run count).
export function countPlannedEvaluations(manifest: ExperimentManifest): number {
  return getMemoryRuns(manifest).length;
}

// Returns the data split targets (train/dev/test) in the manifest.
export function getDatasetSplits(manifest: ExperimentManifest): {
  readonly train: number;
  readonly development: number;
  readonly test: number;
} {
  return manifest.feedbackComparison.datasetTarget;
}
