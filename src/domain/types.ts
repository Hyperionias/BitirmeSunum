/**
 * Projenin ortak alan tiplerini ve kimlik on eklerini tanimlayan modul.
 *
 * Olay, varlik, iliski, aday ve geri bildirim icin kararli kimlik tiplerini;
 * hafiza modlari, politika eylemleri, kayit yapilari ve ozellik vektorlerini
 * tanimlar. Bu tipler konusma, gozlem ve hafiza katmanlarinca paylasilir.
 *
 * Giris: yok (sadece tip tanimlari).
 * Cikis: proje genelinde kullanilan TypeScript tipleri.
 * Rol: veri modelinin tek ve ortak tanim noktasi.
 */
export type EventId = `evt_${string}`;
// Kararli on ekli kimlik tipleri (evt_, ent_, rel_, cand_, fb_).
export type EntityId = `ent_${string}`;
export type RelationId = `rel_${string}`;
export type CandidateId = `cand_${string}`;
export type FeedbackId = `fb_${string}`;
// Karsilastirilan hafiza yontemleri.
export type MemoryMode = 'M0' | 'M1' | 'M2';
// Aday icin izin verilen politika kararlari (dogrudan onay ayri tutulur).
export type PolicyAction = 'ask_confirmation' | 'skip_candidate';
// Egitim/degerlendirme veri bolumleri.
export type DatasetSplit = 'train' | 'development' | 'test';

// Uc boyutlu konum.
export interface Position { readonly x: number; readonly y: number; readonly z: number }
// Bir kaydin kanit bilgileri; tum kalici kayitlarca kalitilir.
export interface Evidence {
  readonly evidence_ids: readonly EventId[];
  readonly source: 'bot_observation' | 'player_statement';
  readonly observed_at: string; // Saat dilimi içeren ISO 8601; depolama şemasında doğrulanacak.
}
// Dogrulanmis bir varlik kaydi (oyuncu, yer, kaynak veya sandik).
export interface Entity extends Evidence {
  readonly entity_id: EntityId;
  readonly type: 'player' | 'place' | 'resource' | 'chest';
  readonly name: string;
  readonly world_id: string;
  readonly dimension: string;
  readonly position: Position | null;
}
// Iki varlik arasindaki dogrulanmis iliski.
export interface Relation extends Evidence {
  readonly relation_id: RelationId;
  readonly from_entity_id: EntityId;
  readonly to_entity_id: EntityId;
  readonly type: 'visited' | 'near' | 'observed_in' | 'deposit_point';
  readonly valid: boolean;
}

// Politika modeline giren aday ozellikleri.
export interface CandidateFeatures {
  readonly candidate_type: string;
  readonly explicit_memory_request: boolean;
  readonly player_named_location: boolean;
  readonly task_relevance: boolean;
  readonly contains_resource: boolean;
  readonly contains_chest: boolean;
  readonly novelty: 'high' | 'medium' | 'low';
  readonly similar_record_exists: boolean;
}

// Bir adayin yasam dongusundeki durumlari.
export type CandidateStatus = 'pending' | 'approved' | 'rejected' | 'skipped';

// Onay akisindaki hafiza adayi kaydi.
export interface MemoryCandidate {
  readonly schema_version: '1.0';
  readonly candidate_id: CandidateId;
  readonly created_from_event_ids: readonly EventId[];
  readonly candidate_type: 'resource_location' | 'named_place' | 'chest_location' | 'player_fact' | string;
  readonly summary: string;
  readonly features: CandidateFeatures;
  readonly policy_action: PolicyAction | 'direct_approve';
  readonly status: CandidateStatus;
  readonly position?: Position | null | undefined;
  readonly proposed_entity?: {
    readonly type: 'player' | 'place' | 'resource' | 'chest';
    readonly name: string;
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position | null;
  } | undefined;
}

// Aday icin uretilen ogrenme geri bildirim kaydi.
export interface FeedbackRecord {
  readonly schema_version: '1.0';
  readonly feedback_id: FeedbackId;
  readonly candidate_id: CandidateId;
  readonly policy_version: string;
  readonly split: DatasetSplit;
  readonly importance_label: 'important' | 'unimportant';
  readonly policy_action: PolicyAction;
  readonly simulated_reward: number;
  readonly player_response: 'approved' | 'rejected' | null;
  readonly created_at: string;
}
