/**
 * Gorunurluk (visibility) yardimcilari.
 *
 * Bu modul botun bir hedefi gorup goremedigini mesafe ve goruntu hatti
 * kurallariyla denetler. Gozlem katmani yalnizca bu kontrolu gecen veriyi
 * hafizaya alir.
 *
 * Girdi: bot ve hedef konumlari, azami mesafe, goruntu hatti bilgisi.
 * Cikti: VisibilityCheckResult (visible, distance, reason).
 * Projedeki rolu: duvar arkasindaki veya cok uzak bloklarin hafizaya
 * sizmasini engelleyen guvenlik katmanidir.
 */
import type { Position } from '../domain/types.js';

// Botun bir blogu gozlemleyebilecegi azami mesafe (blok cinsinden).
export const DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS = 16;

// Gorunurluk kontrolunun sonucunu tasiyan arayuz.
export interface VisibilityCheckResult {
  readonly visible: boolean;
  readonly distance: number;
  readonly reason?: string | undefined;
}

// Iki konum arasindaki uc boyutlu Oklid mesafesini hesaplar.
export function euclideanDistance3D(a: Position, b: Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// Hedefin gorunur olup olmadigini mesafe ve goruntu hatti kurallariyla denetler.
export function isTargetVisible(
  botPosition: Position,
  targetPosition: Position,
  maxDistanceBlocks: number = DEFAULT_MAX_OBSERVATION_DISTANCE_BLOCKS,
  hasLineOfSight: boolean = true,
): VisibilityCheckResult {
  // Once bot ile hedef arasindaki mesafeyi hesaplar.
  const distance = euclideanDistance3D(botPosition, targetPosition);

  // Mesafe siniri asildiysa hedef gorunmez sayilir.
  if (distance > maxDistanceBlocks) {
    return {
      visible: false,
      distance,
      reason: `Mesafe sınırı aşıldı: ${distance.toFixed(1)} > ${maxDistanceBlocks} blok`,
    };
  }

  // Goruntu hatti engelliyse hedef gorunmez sayilir.
  if (!hasLineOfSight) {
    return {
      visible: false,
      distance,
      reason: 'Görüş hattı engellendi (duvar arkası veya opak blok var).',
    };
  }

  // Her iki denetim de gectiyse hedef gorunur sayilir.
  return {
    visible: true,
    distance,
  };
}
