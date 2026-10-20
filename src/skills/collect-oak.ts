/**
 * Mese kutu (oak_log) toplama becerisi.
 *
 * Bu modul botun gorunur oak_log bloklarini kirmasini ve envantere almasini
 * yonetir. Yetki, sayi siniri, envanter dolulugu ve yeniden planlama
 * denetimlerini icerir.
 *
 * Girdi: AgentResponse (collect_oak eylemi ve count), SkillContext.
 * Cikti: SkillResult (verified_success veya failed/cancelled/timed_out).
 * Projedeki rolu: izinli bes beceriden biri olan odun toplamayi gerceklestirir.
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

// Envanterde aranacak oak_log esya adi.
export const OAK_LOG_ITEM_NAME = 'oak_log';
// Tek cagrida toplanabilecek azami oak_log sayisi.
export const MAX_COLLECT_OAK_COUNT = 16;
// Varsayilan yeniden planlama (replan) hakki.
export const DEFAULT_COLLECT_MAX_REPLANS = 2;

// oak_log toplama is akisini gerceklestiren beceri sinifi.
export class CollectOakSkill implements SkillExecutor {
  // Dunya bagdastiricisini ve azami toplama sayisini saklar.
  constructor(
    private readonly world: SkillWorldAdapter,
    private readonly maxAllowedCount = MAX_COLLECT_OAK_COUNT,
  ) {}

  // Toplama gorevini dogrular, yurutur ve envanter artisini dogrular.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Yanlis eylem turu icin hemen basarisiz don.
    if (response.action !== 'collect_oak') {
      return { status: 'failed', message: 'Geçersiz beceri çağrısı: collect_oak bekleniyordu.' };
    }

    // Oyuncu onayi olmadan toplama baslatilmaz.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Yetkisiz oyuncu için meşe toplama başlatılamaz.' };
    }

    // Istenen count alanini alir ve tipini denetler.
    const rawCount = response.action_args['count'];
    // count pozitif tam sayi degilse reddeder.
    if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount <= 0) {
      return { status: 'failed', message: 'Geçersiz meşe kütüğü sayısı (count pozitif tam sayı olmalı).' };
    }

    // Izin verilen ust sinir asilamaz.
    if (rawCount > this.maxAllowedCount) {
      return {
        status: 'failed',
        message: `İstenen meşe kütüğü sayısı (${rawCount}) izin verilen üst sınırı (${this.maxAllowedCount}) aşıyor.`,
      };
    }

    // Hedef sayi, replan limiti ve baslangic envanter sayisini hazirlar.
    const targetCount = rawCount;
    const maxReplans = context.max_replans ?? DEFAULT_COLLECT_MAX_REPLANS;
    const initialOakCount = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);

    // Sure ve iptal sinirlari altinda toplama dongusunu yurutur.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        // Yeniden planlama sayacini sifirlar.
        let replanCount = 0;

        // Hedef sayiya ulasilana kadar dongude calisir.
        while (this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount < targetCount) {
          // Iptal sinyali geldiyse gorevi sonlandirir.
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Meşe toplama görevi iptal edildi.');
          }

          // Envanter doluysa toplamaya devam edilemez.
          if (this.world.isInventoryFull()) {
            const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
            return {
              status: 'failed' as const,
              message: `Envanter dolu; meşe toplama durduruldu (${collectedSoFar}/${targetCount} toplandı).`,
            };
          }

          // Guncel gorunur oak_log konumlarini alir.
          const visibleLogs = this.world.findVisibleOakLogs();
          if (visibleLogs.length === 0) {
            const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
            return {
              status: 'failed' as const,
              message:
                collectedSoFar > 0
                  ? `Kısmi toplama: görünür başka oak_log kalmadı (${collectedSoFar}/${targetCount} envantere alındı).`
                  : 'Görünür alanda erişilebilir oak_log bulunamadı.',
            };
          }

          // En yakin bloktan baslamak uzere mesafeye gore siralar.
          const botPos = this.world.getBotState().position;
          const sortedLogs = [...visibleLogs].sort(
            (a, b) => euclideanDistance3D(botPos, a) - euclideanDistance3D(botPos, b),
          );
          const nextLog = sortedLogs[0];
          if (!nextLog) {
            break;
          }

          // Kirma oncesi envanter sayisini kaydeder.
          const countBeforeMine = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);

          // Secilen blogu kirmaya calisir; hata replan hakkini azaltir.
          try {
            await this.world.mineAndCollectOakLog(nextLog, signal);
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Meşe toplama görevi iptal edildi.');
            }
            replanCount++;
            if (replanCount > maxReplans) {
              const collectedSoFar = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME) - initialOakCount;
              const errMsg = err instanceof Error ? err.message : String(err);
              return {
                status: 'failed' as const,
                message: `Meşe toplama yeniden planlama sınırını (${maxReplans}) aştı (${collectedSoFar}/${targetCount}): ${errMsg}`,
              };
            }
            continue;
          }

          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Meşe toplama görevi iptal edildi.');
          }

          // Kirma sonrasi sayiyi karsilastirarak gercek artisi dogrular.
          const countAfterMine = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);
          if (countAfterMine <= countBeforeMine) {
            replanCount++;
            if (replanCount > maxReplans) {
              const collectedSoFar = countAfterMine - initialOakCount;
              return {
                status: 'failed' as const,
                message: `Blok kırıldı ancak eşya envantere alınamadı (${collectedSoFar}/${targetCount} toplandı).`,
              };
            }
          }
        }

        // Dongu bitince toplam artisi hesaplar ve hedefi dogrular.
        const finalOakCount = this.world.getInventoryItemCount(OAK_LOG_ITEM_NAME);
        const collectedDelta = finalOakCount - initialOakCount;

        if (collectedDelta < targetCount) {
          return {
            status: 'failed' as const,
            message: `Envanter doğrulaması başarısız: ${collectedDelta}/${targetCount} oak_log toplandı.`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `${collectedDelta} adet oak_log başarıyla toplandı ve envanter artışı doğrulandı (${initialOakCount} -> ${finalOakCount}).`,
        };
      // Gorev nasil biterse bitsin kazma ve hareket durumunu temizler.
      } finally {
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Kazma, yol bulma ve kontrol durumlarini temizler; hatalari yutar.
  async stop(): Promise<void> {
    try {
      this.world.stopDigging();
    } catch {
      // Temizlik hatası yutulur.
    }
    try {
      this.world.clearPathfinderGoal();
    } catch {
      // Temizlik hatası yutulur.
    }
    try {
      this.world.clearControlStates();
    } catch {
      // Temizlik hatası yutulur.
    }
  }
}
