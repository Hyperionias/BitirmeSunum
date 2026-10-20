/**
 * Olay (event) sablonlari.
 *
 * Bu modul gozlem, konusma, onay ve durum degisimi olaylarinin tek ve tutarli
 * bir temsille kaydedilmesi icin kullanilan MemoryEvent arayuzunu tanimlar.
 *
 * Girdi: yok (yalnizca tip tanimlari icerir).
 * Cikti: MemoryEvent arayuzu (dogrulanabilir hafiza olay kaydinin yapisi).
 * Projedeki rolu: gozlem ve hafiza katmanlari arasindaki ortak olay sablonudur.
 */
import type { EntityId, EventId, Position, RelationId } from '../domain/types.js';

// Dogrulanabilir tek bir hafiza olayinin alanlarini tanimlar.
export interface MemoryEvent {
  readonly schema_version: '1.0';
  readonly event_id: EventId;
  readonly event_type: 'observation' | 'conversation' | 'confirmation' | 'state_change';
  readonly source: 'bot_observation' | 'player_statement';
  readonly world_id: string;
  readonly dimension: string;
  readonly observed_at: string; // ISO 8601
  readonly position: Position | null;
  readonly summary: string;
  // Olayi destekleyen kanit bilgileri; gorunurluk ve mesafe gibi gozlem ayrintilari.
  readonly evidence: {
    readonly block_type?: string | undefined;
    readonly line_of_sight: boolean;
    readonly distance: number;
    readonly target_entity_id?: EntityId | undefined;
    readonly target_relation_id?: RelationId | undefined;
  };
  // Bu olayin yerini aldigi onceki olay kimligi; yoksa null.
  readonly supersedes: EventId | null;
}
