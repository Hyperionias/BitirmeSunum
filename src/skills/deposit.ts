/**
 * deposit.ts - Onayli sandiga esya birakma becerisi.
 *
 * Bu modul botun envanterindeki izinli esyalari (mese kutugu / oak_log)
 * oyuncu tarafindan onaylanmis bir sandiga guvenli sekilde aktarmasini saglar.
 * Sandik konumu ve dayanak olay kimligi onayli hafizada dogrulanir;
 * esya transferi sonrasinda hem bot envanterinin azaldigi hem sandik
 * iceriginin arttigi cift tarafli olarak dogrulanir.
 *
 * Girdi: AgentResponse ('deposit' eylemi ve chest_entity_id), SkillContext.
 * Cikti: SkillResult (verified_success veya failed/cancelled/timed_out).
 * Rol: Izinli bes temel beceriden biri olan sandiga esya depolamayi yonetir.
 */

import type { EntityId } from '../domain/types.js';
import type { AgentResponse } from '../llm/response-schema.js';
import { OAK_LOG_ITEM_NAME } from './collect-oak.js';
import {
  type ChestSession,
  classifyAbortSignal,
  euclideanDistance3D,
  runWithTimeoutAndAbort,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// Sandiga yaklasma kabul mesafesi (blok cinsinden).
export const CHEST_APPROACH_RADIUS_BLOCKS = 2;
// Sandikla etkilesim icin azami izin verilen mesafe.
export const CHEST_INTERACTION_MAX_BLOCKS = 4;
// Varsayilan rota yeniden planlama (replan) hakki.
export const DEFAULT_DEPOSIT_MAX_REPLANS = 2;

// Onayli sandiga esya aktarim is akisini yoneten beceri sinifi.
export class DepositSkill implements SkillExecutor {
  constructor(
    // Dunya erisim ve sandik etkilesim bagdastiricisi.
    private readonly world: SkillWorldAdapter,
    // Sandiga birakilmasina izin verilen esya adi.
    private readonly allowedItemName = OAK_LOG_ITEM_NAME,
  ) {}

  // Sandiga esya birakma islemini dogrular, yurutur ve degisimi teyit eder.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Eylem adi 'deposit' degilse hemen reddet.
    if (response.action !== 'deposit') {
      return { status: 'failed', message: 'Geçersiz beceri çağrısı: deposit bekleniyordu.' };
    }

    // Yetkisiz oyuncu komutuysa reddet.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Yetkisiz oyuncu için sandığa bırakma başlatılamaz.' };
    }

    // chest_entity_id argumanini kontrol et.
    const rawChestId = response.action_args['chest_entity_id'];
    if (typeof rawChestId !== 'string' || !rawChestId.startsWith('ent_')) {
      return { status: 'failed', message: 'Geçersiz veya eksik chest_entity_id.' };
    }

    const chestEntityId = rawChestId as EntityId;
    // Sandik kaydini yalnizca onayli hafizadan coz.
    const chestEntity = this.world.resolveApprovedEntity(chestEntityId);

    // Sandik onayli hafizada bulunamazsa reddet.
    if (!chestEntity) {
      return {
        status: 'failed',
        message: `Sandık kaydı (${chestEntityId}) onaylı hafızada bulunamadı.`,
      };
    }

    // Hedef kayit sandik turunde degilse reddet.
    if (chestEntity.type !== 'chest') {
      return {
        status: 'failed',
        message: `Hedef kayıt (${chestEntityId}) bir sandık değil (tip: ${chestEntity.type}).`,
      };
    }

    // Dogrulanmis dayanak olay kimligi (kanit) yoksa reddet.
    if (chestEntity.evidence_ids.length === 0) {
      return {
        status: 'failed',
        message: `Sandık kaydı (${chestEntityId}) için doğrulanmış dayanak olay kimliği yok.`,
      };
    }

    // Sandigin konumu bilinmiyorsa reddet.
    if (chestEntity.position === null) {
      return {
        status: 'failed',
        message: `Sandık kaydının (${chestEntityId}) konumu bilinmiyor.`,
      };
    }

    // Bot ile sandigin ayni dunya ve boyutta oldugunu dogrula.
    const botInitial = this.world.getBotState();
    if (
      botInitial.world_id !== chestEntity.world_id ||
      botInitial.dimension !== chestEntity.dimension
    ) {
      return {
        status: 'failed',
        message: `Sandık (${chestEntityId}) farklı dünya veya boyutta (${chestEntity.world_id}/${chestEntity.dimension}).`,
      };
    }

    // Botun envanterinde birakilacak esya var mi kontrol et.
    const initialBotItemCount = this.world.getInventoryItemCount(this.allowedItemName);
    if (initialBotItemCount <= 0) {
      return {
        status: 'failed',
        message: `Envanterde bırakılacak izinli eşya (${this.allowedItemName}) yok.`,
      };
    }

    const chestPosition = chestEntity.position;
    const maxReplans = context.max_replans ?? DEFAULT_DEPOSIT_MAX_REPLANS;

    // Zaman asimi ve iptal korumasi altinda depolama akisini calistir.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      let chestSession: ChestSession | undefined;
      try {
        let attempt = 0;
        let lastMoveError: string | undefined;

        // Sandiga yaklasma rotasini planla ve yuru.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Sandığa bırakma görevi iptal edildi.');
          }
          try {
            await this.world.moveToPosition(chestPosition, CHEST_APPROACH_RADIUS_BLOCKS, signal);
            lastMoveError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Sandığa bırakma görevi iptal edildi.');
            }
            lastMoveError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Sandiga ulasilamadiysa hata dondur.
        if (lastMoveError !== undefined) {
          return {
            status: 'failed' as const,
            message: `Sandığa (${chestEntityId}) ulaşılamadı (${maxReplans} yeniden planlama denendi): ${lastMoveError}`,
          };
        }

        // Sandik yanindayken dunya ve boyut kontrolu yap.
        const botAtChest = this.world.getBotState();
        if (
          botAtChest.world_id !== chestEntity.world_id ||
          botAtChest.dimension !== chestEntity.dimension
        ) {
          return {
            status: 'failed' as const,
            message: 'Sandık yanında dünya veya boyut uyuşmazlığı tespit edildi.',
          };
        }

        // Sandiga olan son mesafeyi denetle.
        const distance = euclideanDistance3D(botAtChest.position, chestPosition);
        if (distance > CHEST_INTERACTION_MAX_BLOCKS) {
          return {
            status: 'failed' as const,
            message: `Sandık etkileşim mesafesinde değil (${distance.toFixed(2)} > ${CHEST_INTERACTION_MAX_BLOCKS} blok).`,
          };
        }

        // Sandigi acmadan once botun esya sayisini kaydet.
        const botCountBefore = this.world.getInventoryItemCount(this.allowedItemName);
        // Sandik etkilesim oturumu ac.
        chestSession = await this.world.openChestSession(chestPosition, signal);
        // Sandiktaki mevcut esya sayisini kaydet.
        const chestCountBefore = chestSession.getChestItemCount(this.allowedItemName);

        // Esyalari sandiga transfer et.
        await chestSession.depositItems(this.allowedItemName, botCountBefore, signal);

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Sandığa bırakma görevi iptal edildi.');
        }

        // Transfer sonrasi sayimlari al.
        const botCountAfter = this.world.getInventoryItemCount(this.allowedItemName);
        const chestCountAfter = chestSession.getChestItemCount(this.allowedItemName);

        // Degisim farklarini hesapla.
        const botDelta = botCountBefore - botCountAfter;
        const chestDelta = chestCountAfter - chestCountBefore;

        // Hem envanter azalmis hem sandik ayni miktarda artmis olmali.
        if (botDelta <= 0 || chestDelta <= 0 || botDelta !== chestDelta) {
          return {
            status: 'failed' as const,
            message: `Sandık ve envanter değişimi doğrulanamadı (envanter azalışı: ${botDelta}, sandık artışı: ${chestDelta}).`,
          };
        }

        return {
          status: 'verified_success' as const,
          message: `${chestDelta} adet ${this.allowedItemName} onaylı sandığa (${chestEntityId}) bırakıldı ve sandık içeriği artışı doğrulandı.`,
        };
      } finally {
        // Sandik oturumunu guvenle kapat.
        if (chestSession !== undefined) {
          try {
            await chestSession.close();
          } catch {
            // Konteyner kapatma hatasi yutulur.
          }
        }
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Tum hareket ve konteyner etkilesimlerini sifirlar.
  async stop(): Promise<void> {
    try {
      await this.world.closeActiveContainer();
    } catch {
      // Temizlik hatasi yutulur.
    }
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
