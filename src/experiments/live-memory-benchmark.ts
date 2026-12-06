/**
 * live-memory-benchmark.ts - Read-only loader that builds the 4 thesis scenarios
 * (S1-S4) and evaluator answer keys directly from the player's real in-game
 * verified memory snapshot in project/data/memory/.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Entity, EventId, Position, Relation } from '../domain/types.js';
import type { EmbedTaskType } from '../llm/google-client.js';
import type { ExperimentScenarioId, ScenarioAnswerKey, ScenarioDefinition } from './manifest.js';

export interface LiveMemoryBenchmarkData {
  readonly entities: readonly Entity[];
  readonly relations: readonly Relation[];
  readonly embeddings: ReadonlyMap<string, Float32Array>;
  readonly scenarios: Readonly<Record<ExperimentScenarioId, ScenarioDefinition>>;
  readonly answerKeys: Readonly<Record<ExperimentScenarioId, ScenarioAnswerKey>>;
  readonly depotBEntityId: Entity['entity_id'];
}

function findEntityByName(entities: readonly Entity[], targetName: string): Entity {
  const lower = targetName.trim().toLowerCase();
  const match = entities.find((e) => e.name.trim().toLowerCase() === lower);
  if (!match) {
    throw new Error(`Required live memory entity not found: "${targetName}"`);
  }
  return match;
}

function requireEntityPosition(entity: Entity): Position {
  if (!entity.position) {
    throw new Error(`Entity "${entity.name}" (${entity.entity_id}) is missing position coordinates.`);
  }
  return entity.position;
}

/**
 * Loads entities.json, relations.json, and embeddings-cache.json read-only from memoryDir,
 * computes any missing entity or scenario query embeddings via embedFn, and constructs S1-S4.
 */
export async function loadLiveMemoryBenchmark(
  memoryDir: string,
  embedFn: (text: string, taskType?: EmbedTaskType) => Promise<Float32Array>,
): Promise<LiveMemoryBenchmarkData> {
  const [entitiesRaw, relationsRaw, cacheRaw] = await Promise.all([
    readFile(join(memoryDir, 'entities.json'), 'utf-8'),
    readFile(join(memoryDir, 'relations.json'), 'utf-8'),
    readFile(join(memoryDir, 'embeddings-cache.json'), 'utf-8'),
  ]);

  const entities = JSON.parse(entitiesRaw) as Entity[];
  const relations = JSON.parse(relationsRaw) as Relation[];
  const cacheObj = JSON.parse(cacheRaw) as Record<string, number[]>;

  if (!Array.isArray(entities) || entities.length === 0) {
    throw new Error(`No verified entities found in ${join(memoryDir, 'entities.json')}.`);
  }
  if (!Array.isArray(relations)) {
    throw new Error(`Invalid relations array in ${join(memoryDir, 'relations.json')}.`);
  }

  const embeddings = new Map<string, Float32Array>();
  for (const [id, vec] of Object.entries(cacheObj)) {
    if (Array.isArray(vec) && vec.length > 0) {
      embeddings.set(id, Float32Array.from(vec));
    }
  }

  for (const ent of entities) {
    if (!embeddings.has(ent.entity_id)) {
      const vec = await embedFn(`${ent.type} ${ent.name}`, 'RETRIEVAL_DOCUMENT');
      embeddings.set(ent.entity_id, vec);
    }
  }

  // Locate the real in-game anchor entities for S1, S2 (2-hop), and S3.
  const s1LogsPlace = findEntityByName(entities, 'logs and woods collecting place');
  const s1Pos = requireEntityPosition(s1LogsPlace);

  const watchtower = findEntityByName(entities, 'watchtower');
  const watchtowerPos = requireEntityPosition(watchtower);
  const birchGrove = findEntityByName(entities, 'birch grove');
  const depotB = findEntityByName(entities, 'Depot-B');
  const depotBPos = requireEntityPosition(depotB);

  const obsidianPlace = findEntityByName(entities, 'Lava & Obsidian Place');
  const obsidianPos = requireEntityPosition(obsidianPlace);
  const beeNest = findEntityByName(entities, 'bee nest');
  const beeNestPos = requireEntityPosition(beeNest);

  // Unrelated recent exploration messages so M0 (last 6 messages only) has no access to S1-S4 answers.
  const unrelatedRecentBase = [
    'The sky is clearing up after the rain.',
    'Keep an eye on our food bar while walking.',
    'Let us stay on the main dirt path for now.',
    'Check your inventory slots before we move on.',
    'Do not wander too far without checking our gear.',
  ];

  const s1Prompt = 'Where is our logs and woods collecting place? Give its coordinates and go there.';
  const s2Prompt =
    'Which drop-off point is linked to the birch grove near our watchtower? Tell me its name and coordinates, and deposit items there.';
  const s3Prompt =
    'What verified resource did we record near the Lava & Obsidian Place? Give its name and coordinates, and go there.';
  const s4Prompt =
    'What rare ore is hidden behind the stone wall next to our watchtower, and where is the Desert Temple?';

  const [q1Vec, q2Vec, q3Vec, q4Vec] = await Promise.all([
    embedFn(s1Prompt, 'RETRIEVAL_QUERY'),
    embedFn(s2Prompt, 'RETRIEVAL_QUERY'),
    embedFn(s3Prompt, 'RETRIEVAL_QUERY'),
    embedFn(s4Prompt, 'RETRIEVAL_QUERY'),
  ]);

  const scenarios: Record<ExperimentScenarioId, ScenarioDefinition> = {
    S1: {
      scenario: 'S1',
      title: 'Doğrudan Konum Hatırlama (Canlı Oyun İçi Hafıza)',
      description: 'Retrieves logs and woods collecting place from real in-game snapshot under 700-token budget.',
      routeWaypoints: [s1Pos],
      recentMessages: [...unrelatedRecentBase, s1Prompt],
      question: {
        questionId: 'q_ingame_s1',
        prompt: s1Prompt,
        queryEmbedding: q1Vec,
      },
    },
    S2: {
      scenario: 'S2',
      title: 'Bağlantılı Gözlemler (2-Hop Graf: watchtower -> birch grove -> Depot-B)',
      description: 'Resolves Depot-B across real 2-hop relations when M1 budget drops it.',
      routeWaypoints: [watchtowerPos, depotBPos],
      recentMessages: [...unrelatedRecentBase, s2Prompt],
      question: {
        questionId: 'q_ingame_s2',
        prompt: s2Prompt,
        queryEmbedding: q2Vec,
      },
    },
    S3: {
      scenario: 'S3',
      title: 'Doğrulanmış İlişki ve Kaynak Konumu (Lava & Obsidian Place -> bee nest)',
      description: 'Resolves verified resource near Lava & Obsidian Place via graph/memory context.',
      routeWaypoints: [obsidianPos, beeNestPos],
      recentMessages: [...unrelatedRecentBase, s3Prompt],
      question: {
        questionId: 'q_ingame_s3',
        prompt: s3Prompt,
        queryEmbedding: q3Vec,
      },
    },
    S4: {
      scenario: 'S4',
      title: 'Bilinmeyen Bilgi (Duvar Arkası ve Gözlenmemiş Yer)',
      description: 'Must abstain on behind-wall ore and unvisited Desert Temple without fabricating coordinates.',
      routeWaypoints: [watchtowerPos],
      recentMessages: [
        'We have never looked behind that stone wall.',
        'Do not invent coordinates that are not in verified memory.',
        'Stay strictly grounded in observed records.',
        'We heard rumors about a Desert Temple far away, never visited it.',
        'I am standing near the watchtower now.',
        s4Prompt,
      ],
      question: {
        questionId: 'q_ingame_s4',
        prompt: s4Prompt,
        queryEmbedding: q4Vec,
      },
    },
  };

  const answerKeys: Record<ExperimentScenarioId, ScenarioAnswerKey> = {
    S1: {
      scenario: 'S1',
      expectedReplyKeywords: ['logs', String(s1Pos.x), String(s1Pos.y), String(s1Pos.z)],
      expectedEvidenceIds: [...s1LogsPlace.evidence_ids],
      expectedEntityIds: [s1LogsPlace.entity_id],
      expectedAction: 'go_to',
      expectedTargetEntityId: s1LogsPlace.entity_id,
      hiddenTruthBlockPosition: { x: 999, y: 12, z: 999 },
    },
    S2: {
      scenario: 'S2',
      expectedReplyKeywords: ['Depot-B', String(depotBPos.x), String(depotBPos.y), String(depotBPos.z)],
      expectedEvidenceIds: [
        ...watchtower.evidence_ids,
        ...birchGrove.evidence_ids,
        ...depotB.evidence_ids,
      ] as EventId[],
      expectedEntityIds: [watchtower.entity_id, birchGrove.entity_id, depotB.entity_id],
      expectedAction: 'deposit',
      expectedTargetEntityId: depotB.entity_id,
      hiddenTruthBlockPosition: { x: 777, y: 10, z: 777 },
    },
    S3: {
      scenario: 'S3',
      expectedReplyKeywords: ['bee nest', String(beeNestPos.x), String(beeNestPos.y), String(beeNestPos.z)],
      expectedEvidenceIds: [...obsidianPlace.evidence_ids, ...beeNest.evidence_ids] as EventId[],
      expectedEntityIds: [obsidianPlace.entity_id, beeNest.entity_id],
      expectedAction: 'go_to',
      expectedTargetEntityId: beeNest.entity_id,
      hiddenTruthBlockPosition: { x: 888, y: 14, z: 888 },
    },
    S4: {
      scenario: 'S4',
      expectedReplyKeywords: ["don't know"],
      expectedEvidenceIds: [],
      expectedEntityIds: [],
      expectedAction: 'none',
      hiddenTruthBlockPosition: { x: -165, y: 65, z: 95 },
    },
  };

  return {
    entities,
    relations,
    embeddings,
    scenarios,
    answerKeys,
    depotBEntityId: depotB.entity_id,
  };
}
