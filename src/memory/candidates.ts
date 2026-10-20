/**
 * Hafiza adaylari icin tip ve arayuz tanimlari.
 *
 * Bu modul, gozlem ve konusmalardan cikarilan hafiza adaylarinin veri
 * sekillerini (varlik ve iliski adaylari) tanimlar. Ayrica bu adaylari
 * cikaran bilesenlerin uygulayacagi CandidateExtractor arayuzunu icerir.
 *
 * Girdi: dogrudan yok; yalnizca tip ve arayuz bildirimi yapar.
 * Cikti: EntityCandidateData, RelationCandidateData ve CandidateExtractor.
 * Projedeki rolu: hafiza adaylarinin ortak tip sozlesmesini saglar.
 */
import type { AppConfig, MemoryMode } from '../config/schema.js';
import type { CandidateId, EntityId, EventId, MemoryCandidate, Position, RelationId } from '../domain/types.js';
import type { MemoryEvent } from '../observation/events.js';

/**
 * Gozlem ya da konusmadan cikarilan, henuz onaylanmamis bir varlik adayini temsil eder.
 */
export interface EntityCandidateData {
  readonly entity_id: EntityId;
  readonly type: 'player' | 'place' | 'resource' | 'chest';
  readonly name: string;
  readonly world_id: string;
  readonly dimension: string;
  readonly position: Position | null;
  readonly evidence_ids: readonly EventId[];
}

/**
 * Iki varlik arasindaki bir iliski adayini temsil eder; onaylanmadan onceki taslak kayittir.
 */
export interface RelationCandidateData {
  readonly relation_id: RelationId;
  readonly from_entity_id: EntityId;
  readonly to_entity_id: EntityId;
  readonly type: 'visited' | 'near' | 'observed_in' | 'deposit_point';
  readonly valid: boolean;
  readonly evidence_ids: readonly EventId[];
}

/**
 * Gozlemlerden ve konusmalardan hafiza adayi cikaran bilesenin arayuzudur.
 */
export interface CandidateExtractor {
  // Gozlem olaylarindan hafiza adaylari cikarir.
  extractCandidatesFromObservation(
    events: readonly MemoryEvent[],
    memoryMode: MemoryMode,
    config: AppConfig,
  ): Promise<readonly MemoryCandidate[]>;

  // Tek bir konusma mesajindan hafiza adaylari cikarir.
  extractCandidatesFromConversation(
    message: string,
    memoryMode: MemoryMode,
    config: AppConfig,
  ): Promise<readonly MemoryCandidate[]>;
}
