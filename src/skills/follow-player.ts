/**
 * follow-player.ts - Yetkili oyuncuyu takip etme becerisi.
 *
 * Bu modul botun yalnizca yetkili ve gorunur olan oyuncuyu guvenli mesafeden
 * takip etmesini saglar. Oyuncu goruste degilse tahmini koordinata yurumez,
 * takip sirasinda oyuncu gorusten cikarsa hareketi durdurur.
 *
 * Girdi: AgentResponse ('follow_player' eylemi), SkillContext.
 * Cikti: SkillResult (verified_success veya failed/cancelled/timed_out).
 * Rol: Izinli bes temel beceriden biri olan oyuncu eslik etme islevini yurutur.
 */

import type { AgentResponse } from '../llm/response-schema.js';
import {
  classifyAbortSignal,
  euclideanDistance3D,
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Varsayilan oyuncu takip mesafesi (blok cinsinden).
export const DEFAULT_FOLLOW_DISTANCE_BLOCKS = 2;
// Varsayilan rota yeniden planlama (replan) hakki.
export const DEFAULT_MAX_REPLANS = 2;

// Yetkili oyuncuyu adim adim takip eden beceri sinifi.
export class FollowPlayerSkill implements SkillExecutor {
  constructor(
    // Dunya erisim ve hareket bagdastiricisi.
    private readonly world: SkillWorldAdapter,
    // Takip sirasinda korunacak azami mesafe.
    private readonly followDistanceBlocks = DEFAULT_FOLLOW_DISTANCE_BLOCKS,
  ) {}

  // Takip gorevini dogrular, gorunurlugu denetler ve oyuncuya dogru ilerler.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Eylem adi 'follow_player' degilse hemen reddet.
    if (response.action !== 'follow_player') {
      return { status: 'failed', message: 'Geçersiz beceri çağrısı: follow_player bekleniyordu.' };
    }

    // Oyuncu yetkilendirilmemisse takip baslatilamaz.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Yetkisiz oyuncu için takip başlatılamaz.' };
    }

    const maxReplans = context.max_replans ?? DEFAULT_MAX_REPLANS;

    // Zaman asimi ve iptal korumasi altinda takip dongusunu yurut.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        // Yetkili oyuncunun guncel durumunu al.
        const player = this.world.getAuthorizedPlayerState();
        // Oyuncu yoksa veya botun gorus alaninda degilse tahmini koordinata gidilemez.
        if (!player || !player.visible) {
          await this.stop();
          return {
            status: 'failed' as const,
            message: 'Yetkili oyuncu görünür değil; tahmini koordinata yürünmez.',
          };
        }

        // Bot ile oyuncunun ayni dunya ve boyutta oldugunu dogrula.
        const botInitial = this.world.getBotState();
        if (botInitial.world_id !== player.world_id || botInitial.dimension !== player.dimension) {
          await this.stop();
          return {
            status: 'failed' as const,
            message: 'Yetkili oyuncu farklı dünya veya boyutta.',
          };
        }

        let attempt = 0;
        let lastError: string | undefined;

        // Yeniden planlama hakki kadar oyuncuyu takip adimini calistir.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Takip görevi iptal edildi.');
          }

          // Her adim oncesi oyuncunun hala gorunur oldugunu teyit et.
          const currentPlayer = this.world.getAuthorizedPlayerState();
          if (!currentPlayer || !currentPlayer.visible) {
            await this.stop();
            return {
              status: 'failed' as const,
              message: 'Takip sırasında yetkili oyuncu görüşten çıktı; hareket durduruldu.',
            };
          }

          try {
            // Oyuncunun guncel konumuna dogru bir takip adimi at.
            await this.world.followPlayerStep(currentPlayer.position, this.followDistanceBlocks, signal);
            lastError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Takip görevi iptal edildi.');
            }
            lastError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Tum denemelere ragmen rota olusturulamadiysa hata bildir.
        if (lastError !== undefined) {
          return {
            status: 'failed' as const,
            message: `Takip rotası bulunamadı (${maxReplans} yeniden planlama denendi): ${lastError}`,
          };
        }

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Takip görevi iptal edildi.');
        }

        // Takip sonrasi oyuncu ve bot durumlarini tekrar dogrula.
        const finalPlayer = this.world.getAuthorizedPlayerState();
        const finalBot = this.world.getBotState();

        if (!finalPlayer || !finalPlayer.visible) {
          return {
            status: 'failed' as const,
            message: 'Takip sonunda yetkili oyuncu görünür değil.',
          };
        }

        if (finalBot.world_id !== finalPlayer.world_id || finalBot.dimension !== finalPlayer.dimension) {
          return {
            status: 'failed' as const,
            message: 'Takip sonunda dünya veya boyut uyuşmazlığı tespit edildi.',
          };
        }

        // Oyuncu ile aradaki son mesafeyi hesapla ve izinli aralikta oldugunu teyit et.
        const distance = euclideanDistance3D(finalBot.position, finalPlayer.position);
        if (distance > this.followDistanceBlocks) {
          return {
            status: 'failed' as const,
            message: `Bot yetkili oyuncuya izinli mesafede değil (${distance.toFixed(2)} > ${this.followDistanceBlocks}).`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `Yetkili oyuncu (${finalPlayer.username}) ${distance.toFixed(2)} blok mesafede takip ediliyor.`,
        };
      } finally {
        // Hareket bittiginde temizlik yap.
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Pathfinder hedefini ve hareket durumlarini sifirlar.
  async stop(): Promise<void> {
    try {
      this.world.clearPathfinderGoal();
    } catch {
      // Temizlik hatasi yutulur.
    }
    try {
      this.world.clearControlStates();
    } catch {
      // Temizlik hatasi yutulur.
    }
  }
}
