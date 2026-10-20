/**
 * Kalici hafiza deposunu yoneten MemoryStoreManager sinifi.
 *
 * Bu modul, dogrulanmis varlik ve iliski gorunumlerini JSON dosyalarindan
 * okur/yazar; olay, aday ve geri bildirim kayitlarini JSONL gunceluklerine
 * ekler ve onaylanan adayi kalici hafizaya isler.
 *
 * Girdi: dataDir altindaki entities.json, relations.json ve JSONL dosyalari.
 * Cikti: VerifiedMemorySnapshot, Entity, Relation ve kayit listeleri.
 * Projedeki rolu: hafizanin tek okuma/yazma giris noktasidir.
 */
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Entity, Relation, MemoryCandidate, FeedbackRecord, EntityId, EventId, RelationId, Position } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';
import { writeAtomicJson, readJsonFile } from '../storage/atomic-json.js';
import { appendJsonlRecord, readJsonlRecords } from '../storage/append-jsonl.js';

/**
 * Kalici hafizanin dogrulanmis guncel gorunumu: varliklar ve iliskiler.
 */
export interface VerifiedMemorySnapshot {
  readonly entities: Entity[];
  readonly relations: Relation[];
}

/**
 * Hafiza dosyalarina okuma/yazma yapan merkezi yonetici sinif.
 */
export class MemoryStoreManager {
  // Her veri turunun veri dizinindeki dosya yolu.
  private readonly entitiesPath: string;
  private readonly relationsPath: string;
  private readonly eventsPath: string;
  private readonly candidatesPath: string;
  private readonly feedbackPath: string;

  // Veri dizinindeki dosya yollarini olusturur.
  constructor(private readonly dataDir: string) {
    this.entitiesPath = join(dataDir, 'entities.json');
    this.relationsPath = join(dataDir, 'relations.json');
    this.eventsPath = join(dataDir, 'events.jsonl');
    this.candidatesPath = join(dataDir, 'candidates.jsonl');
    this.feedbackPath = join(dataDir, 'feedback.jsonl');
  }

  // Varlik ve iliski dosyalarini okuyup dogrulanmis anlik gorunumu dondurur.
  async loadSnapshot(): Promise<VerifiedMemorySnapshot> {
    const entities = await readJsonFile<Entity[]>(this.entitiesPath, []);
    const relations = await readJsonFile<Relation[]>(this.relationsPath, []);
    return { entities, relations };
  }

  // Varlik listesini atomik yazim ile entities.json dosyasina kaydeder.
  async saveEntities(entities: readonly Entity[]): Promise<void> {
    await writeAtomicJson(this.entitiesPath, [...entities]);
  }

  // Iliski listesini atomik yazim ile relations.json dosyasina kaydeder.
  async saveRelations(relations: readonly Relation[]): Promise<void> {
    await writeAtomicJson(this.relationsPath, [...relations]);
  }

  // Bir gozlem olayini events.jsonl guncelugune ekler.
  async appendEvent(event: MemoryEvent): Promise<void> {
    await appendJsonlRecord(this.eventsPath, event);
  }

  // Bir hafiza adayini candidates.jsonl guncelugune ekler.
  async appendCandidate(candidate: MemoryCandidate): Promise<void> {
    await appendJsonlRecord(this.candidatesPath, candidate);
  }

  // Bir geri bildirim kaydini feedback.jsonl guncelugune ekler.
  async appendFeedback(feedback: FeedbackRecord): Promise<void> {
    await appendJsonlRecord(this.feedbackPath, feedback);
  }

  // Onaylanmis bir adayi kalici varlik ve iliskilere donusturup kaydeder.
  async commitApprovedCandidate(
    candidate: MemoryCandidate,
    relatedEntities?: readonly { targetEntityId: EntityId; relationType: 'visited' | 'near' | 'observed_in' | 'deposit_point' }[],
  ): Promise<{ entity: Entity; relations: Relation[] }> {
    // Yalnizca 'approved' durumundaki adaylar kalici hafizaya yazilabilir.
    if (candidate.status !== 'approved') {
      throw new Error(`Onaylanmamış hafıza adayı ("${candidate.candidate_id}") kalıcı hafızaya kaydedilemez.`);
    }

    const snapshot = await this.loadSnapshot();
    const entityId: EntityId = `ent_${randomUUID()}`;
    const nowIso = new Date().toISOString();

    // Onaylanan adayi kalici varliga donusturur; eksik alanlarda varsayilan kullanir.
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

    // Ilgili varliklar verilmisse bunlar icin iliski kayitlari uretir.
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

    // Yeni varligi ve varsa iliskileri mevcut gorunume ekleyip kaydeder.
    await this.saveEntities([...snapshot.entities, entity]);
    if (newRelations.length > 0) {
      await this.saveRelations([...snapshot.relations, ...newRelations]);
    }

    await this.appendCandidate(candidate);

    return { entity, relations: newRelations };
  }

  // Tum hafiza adaylarini JSONL dosyasindan okur.
  async readAllCandidates(): Promise<MemoryCandidate[]> {
    return readJsonlRecords<MemoryCandidate>(this.candidatesPath);
  }

  // Tum gozlem olaylarini JSONL dosyasindan okur.
  async readAllEvents(): Promise<MemoryEvent[]> {
    return readJsonlRecords<MemoryEvent>(this.eventsPath);
  }

  // Tum geri bildirim kayitlarini JSONL dosyasindan okur.
  async readAllFeedback(): Promise<FeedbackRecord[]> {
    return readJsonlRecords<FeedbackRecord>(this.feedbackPath);
  }
}
