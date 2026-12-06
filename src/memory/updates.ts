/**
 * MemoryStoreManager class managing the persistent memory store.
 *
 * This module reads/writes the verified entity and relation views from JSON files;
 * appends event, candidate and feedback records to JSONL logs
 * and commits an approved candidate to persistent memory.
 *
 * Input: entities.json, relations.json and JSONL files under dataDir.
 * Output: VerifiedMemorySnapshot, Entity, Relation and record lists.
 * Role in the project: the single read/write entry point of memory.
 */
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Entity, Relation, MemoryCandidate, FeedbackRecord, EntityId, EventId, RelationId, Position } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';
import { writeAtomicJson, readJsonFile } from '../storage/atomic-json.js';
import { appendJsonlRecord, readJsonlRecords } from '../storage/append-jsonl.js';

/**
 * Verified current view of persistent memory: entities and relations.
 */
export interface VerifiedMemorySnapshot {
  readonly entities: Entity[];
  readonly relations: Relation[];
}

// Shared lock chain for all manager instances using the same data directory.
// Key: absolute data directory; value: Promise of the last queued operation.
const DATA_DIR_LOCKS = new Map<string, Promise<unknown>>();

/**
 * Central manager class that reads/writes memory files.
 */
export class MemoryStoreManager {
  // File path of each data type in the data directory.
  private readonly entitiesPath: string;
  private readonly relationsPath: string;
  private readonly eventsPath: string;
  private readonly candidatesPath: string;
  private readonly feedbackPath: string;
  private readonly embeddingsCachePath: string;

  // Builds file paths in the data directory.
  constructor(private readonly dataDir: string) {
    this.entitiesPath = join(dataDir, 'entities.json');
    this.relationsPath = join(dataDir, 'relations.json');
    this.eventsPath = join(dataDir, 'events.jsonl');
    this.candidatesPath = join(dataDir, 'candidates.jsonl');
    this.feedbackPath = join(dataDir, 'feedback.jsonl');
    this.embeddingsCachePath = join(dataDir, 'embeddings-cache.json');
  }

  // Runs read-modify-write critical sections serially per data directory.
  // Concurrent operations on the same directory cannot overwrite each other (prevents lost updates).
  async runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const key = resolve(this.dataDir);
    const previous = DATA_DIR_LOCKS.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    DATA_DIR_LOCKS.set(key, tail);
    try {
      return await run;
    } finally {
      // The entry is cleaned up if no other operation is waiting in the queue.
      if (DATA_DIR_LOCKS.get(key) === tail) DATA_DIR_LOCKS.delete(key);
    }
  }

  // Reads entity and relation files and returns the verified snapshot.
  async loadSnapshot(): Promise<VerifiedMemorySnapshot> {
    const rawEntities = await readJsonFile<Entity[] | { entities?: Entity[] }>(this.entitiesPath, []);
    const rawRelations = await readJsonFile<Relation[] | { relations?: Relation[] }>(this.relationsPath, []);
    const entities = Array.isArray(rawEntities)
      ? rawEntities
      : Array.isArray(rawEntities?.entities)
        ? rawEntities.entities
        : [];
    const relations = Array.isArray(rawRelations)
      ? rawRelations
      : Array.isArray(rawRelations?.relations)
        ? rawRelations.relations
        : [];
    return { entities, relations };
  }

  // Saves the entity list to entities.json with an atomic write.
  async saveEntities(entities: readonly Entity[]): Promise<void> {
    await writeAtomicJson(this.entitiesPath, [...entities]);
  }

  // Saves the relation list to relations.json with an atomic write.
  async saveRelations(relations: readonly Relation[]): Promise<void> {
    await writeAtomicJson(this.relationsPath, [...relations]);
  }

  // Appends an observation event to the events.jsonl log.
  async appendEvent(event: MemoryEvent): Promise<void> {
    await appendJsonlRecord(this.eventsPath, event);
  }

  // Appends a memory candidate to the candidates.jsonl log.
  async appendCandidate(candidate: MemoryCandidate): Promise<void> {
    await appendJsonlRecord(this.candidatesPath, candidate);
  }

  // Appends a feedback record to the feedback.jsonl log.
  async appendFeedback(feedback: FeedbackRecord): Promise<void> {
    await appendJsonlRecord(this.feedbackPath, feedback);
  }

  // Converts an approved candidate into persistent entities and relations and saves them.
  async commitApprovedCandidate(
    candidate: MemoryCandidate,
    relatedEntities?: readonly { targetEntityId: EntityId; relationType: 'visited' | 'near' | 'observed_in' | 'deposit_point' }[],
  ): Promise<{ entity: Entity; relations: Relation[] }> {
    // Only candidates with status 'approved' can be written to persistent memory.
    if (candidate.status !== 'approved') {
      throw new Error(`Unapproved memory candidate ("${candidate.candidate_id}") cannot be saved to persistent memory.`);
    }

    // Read, update and write happen in a single exclusive section.
    return this.runExclusive(async () => {
      const snapshot = await this.loadSnapshot();
      const entityId: EntityId = `ent_${randomUUID()}`;
      const nowIso = new Date().toISOString();

      // Converts the approved candidate into a persistent entity; uses defaults for missing fields.
      const entity: Entity = {
        entity_id: entityId,
        type: candidate.proposed_entity?.type ?? (candidate.candidate_type === 'chest_location' ? 'chest' : candidate.candidate_type === 'resource_location' ? 'resource' : 'place'),
        name: candidate.proposed_entity?.name ?? candidate.summary,
        world_id: candidate.proposed_entity?.world_id ?? 'world_main',
        dimension: candidate.proposed_entity?.dimension ?? 'overworld',
        position: candidate.position ?? candidate.proposed_entity?.position ?? null,
        evidence_ids: candidate.created_from_event_ids,
        source: 'player_statement',
        observed_at: nowIso,
      };

      // If related entities are given, creates relation records for them.
      const newRelations: Relation[] = [];
      if (relatedEntities) {
        for (const rel of relatedEntities) {
          const relation: Relation = {
            relation_id: `rel_${randomUUID()}` as RelationId,
            from_entity_id: entityId,
            to_entity_id: rel.targetEntityId,
            type: rel.relationType,
            valid: true,
            evidence_ids: candidate.created_from_event_ids,
            source: 'player_statement',
            observed_at: nowIso,
          };
          newRelations.push(relation);
        }
      }

      // Adds the new entity and any relations to the current view and saves.
      await this.saveEntities([...snapshot.entities, entity]);
      if (newRelations.length > 0) {
        await this.saveRelations([...snapshot.relations, ...newRelations]);
      }

      await this.appendCandidate(candidate);

      return { entity, relations: newRelations };
    });
  }

  // Reads all memory candidates from the JSONL file.
  async readAllCandidates(): Promise<MemoryCandidate[]> {
    return readJsonlRecords<MemoryCandidate>(this.candidatesPath);
  }

  // Reads all observation events from the JSONL file.
  async readAllEvents(): Promise<MemoryEvent[]> {
    return readJsonlRecords<MemoryEvent>(this.eventsPath);
  }

  // Reads all feedback records from the JSONL file.
  async readAllFeedback(): Promise<FeedbackRecord[]> {
    return readJsonlRecords<FeedbackRecord>(this.feedbackPath);
  }

  // Updates an entity's temporal status (e.g. 'depleted' on re-observation) and appends the new evidence ID atomically.
  async updateEntityStatus(
    entityId: EntityId,
    status: 'active' | 'depleted' | 'updated',
    evidenceEventId: EventId,
  ): Promise<Entity | null> {
    return this.runExclusive(async () => {
      const snapshot = await this.loadSnapshot();
      const idx = snapshot.entities.findIndex((e) => e.entity_id === entityId);
      if (idx === -1) return null;

      const existing = snapshot.entities[idx]!;
      const mergedEvidence = existing.evidence_ids.includes(evidenceEventId)
        ? existing.evidence_ids
        : [...existing.evidence_ids, evidenceEventId];

      const updated: Entity = {
        ...existing,
        status,
        updated_at: new Date().toISOString(),
        evidence_ids: mergedEvidence,
      };
      const nextEntities = [...snapshot.entities];
      nextEntities[idx] = updated;
      await this.saveEntities(nextEntities);
      return updated;
    });
  }

  // Loads cached entity embeddings from disk (entity_id -> Float32Array).
  async loadEmbeddingsCache(): Promise<Map<string, Float32Array>> {
    const raw = await readJsonFile<Record<string, number[]>>(this.embeddingsCachePath, {});
    const result = new Map<string, Float32Array>();
    if (raw && typeof raw === 'object') {
      for (const [key, arr] of Object.entries(raw)) {
        if (Array.isArray(arr) && arr.length > 0 && arr.every((n) => typeof n === 'number' && Number.isFinite(n))) {
          result.set(key, Float32Array.from(arr));
        }
      }
    }
    return result;
  }

  // Atomically persists entity embeddings cache to disk.
  async saveEmbeddingsCache(embeddings: ReadonlyMap<string, Float32Array>): Promise<void> {
    const serialized: Record<string, number[]> = {};
    for (const [key, vec] of embeddings.entries()) {
      serialized[key] = Array.from(vec);
    }
    await writeAtomicJson(this.embeddingsCachePath, serialized);
  }
}
