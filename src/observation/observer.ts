/**
 * Dunya gozlemcisi (WorldObserver).
 *
 * Bu modul botun gordugu bloklari dogrulayip hafiza olaylarina (MemoryEvent)
 * donusturur. Yalnizca goruntu hatti ve mesafe kontrolunden gecen ve onceki
 * gozlemden farkli olan bloklar icin yeni olay uretir.
 *
 * Girdi: BlockObservationCandidate (konum, blok tipi, goruntu hatti bilgisi).
 * Cikti: MemoryEvent | null (uretilemezse null).
 * Projedeki rolu: gozlem katmaninin ham veriyi guvenli hafiza kaydina
 * ceviren ana bilesenidir.
 */
import { randomUUID } from 'node:crypto';
import type { Position } from '../domain/types.js';
import type { SkillWorldAdapter } from '../skills/contracts.js';
import type { MemoryEvent } from './events.js';
import { DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS, isTargetVisible } from './visibility.js';

// Gozlem adayi olarak degerlendirilecek tek bir blogun girdi verisini tanimlar.
export interface BlockObservationCandidate {
  readonly position: Position;
  readonly block_type: string;
  readonly has_line_of_sight: boolean;
}

// Gorulen bloklari denetleyip tekrarsiz hafiza olaylari ureten gozlemci.
export class WorldObserver {
  // Konum anahtari -> son gozlenen blok tipi; tekrar eden olaylari filtreler.
  private lastObservedFingerprints = new Map<string, string>();

  // Dunya bagdastiricisini ve gozlem mesafesi sinirini saklar.
  constructor(
    private readonly world: SkillWorldAdapter,
    private readonly maxDistanceBlocks: number = DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS,
  ) {}

  /**
   * Yalnızca görüş hattı ve mesafe kontrolünden geçen bloklar için denetlenebilir olay üretir.
   * Ham yüklü bloklar filtrelenir; duvar arkası veya 16 blok dışı kaydedilmez.
   */
  observeBlock(candidate: BlockObservationCandidate): MemoryEvent | null {
    // Botun guncel dunya, boyut ve konum bilgisini alir.
    const botState = this.world.getBotState();
    // Aday blogun goruntu hatti ve mesafe siniri icinde olup olmadigini denetler.
    const visibilityCheck = isTargetVisible(
      botState.position,
      candidate.position,
      this.maxDistanceBlocks,
      candidate.has_line_of_sight,
    );

    // Gorunmeyen aday icin olay uretilmez.
    if (!visibilityCheck.visible) {
      return null;
    }

    // Ayni konumdaki degisimi izlemek icin konumdan sabit bir anahtar turetilir.
    const locKey = `${candidate.position.x},${candidate.position.y},${candidate.position.z}`;
    const previousType = this.lastObservedFingerprints.get(locKey);

    // Blok tipi degismediyse mukerrer olay uretilmez.
    if (previousType === candidate.block_type) {
      // Değişmeyen blok için mükerrer olay üretme (filtreleme).
      return null;
    }

    // Yeni blok tipini en son gozlenen durum olarak kaydeder.
    this.lastObservedFingerprints.set(locKey, candidate.block_type);

    // Dogrulanan gozlemden bir hafiza olayi olusturur.
    const event: MemoryEvent = {
      schema_version: '1.0',
      event_id: `evt_${randomUUID()}`,
      event_type: 'observation',
      source: 'bot_observation',
      world_id: botState.world_id,
      dimension: botState.dimension,
      observed_at: new Date().toISOString(),
      position: candidate.position,
      summary: `${candidate.block_type} bloğu gözlendi (mesafe: ${visibilityCheck.distance.toFixed(1)}).`,
      evidence: {
        block_type: candidate.block_type,
        line_of_sight: candidate.has_line_of_sight,
        distance: visibilityCheck.distance,
      },
      supersedes: null,
    };

    return event;
  }
}
