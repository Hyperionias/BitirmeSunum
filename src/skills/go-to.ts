/**
 * go-to.ts - Dogrulanmis hedefe gitme becerisi.
 *
 * Bu modul botun yalnizca oyuncu tarafindan onaylanmis ve dayanak kaniti
 * bulunan konumlara guvenli rota planlayarak gitmesini saglar.
 * Oyuncu onayi veya acik gitme istegi yoksa ya da hedef onayli hafizada
 * bulunmuyorsa kesinlikle koordinat uydurmaz ve hareketi reddeder.
 *
 * Girdi: AgentResponse ('go_to' eylemi ve target_entity_id), SkillContext.
 * Cikti: SkillResult (verified_success veya failed/cancelled/timed_out).
 * Rol: Izinli bes temel beceriden biri olan konumlar arasi seyahati yonetir.
 */

import type { EntityId } from '../domain/types.js';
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

// Hedefe varis kabul mesafesi (blok cinsinden).
export const GO_TO_ARRIVAL_RADIUS_BLOCKS = 2;
// Varsayilan rota yeniden planlama (replan) deneme sayisi.
export const DEFAULT_GO_TO_MAX_REPLANS = 2;

// Onayli hedefe gitme is akisini yoneten beceri sinifi.
export class GoToSkill implements SkillExecutor {
  constructor(
    // Dunya erisim ve hareket bagdastiricisi.
    private readonly world: SkillWorldAdapter,
    // Varis kabul yaricapi.
    private readonly arrivalRadiusBlocks = GO_TO_ARRIVAL_RADIUS_BLOCKS,
  ) {}

  // Hedefe gitme gorevini dogrular, planlar ve varisi teyit eder.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Eylem adi 'go_to' degilse hemen reddet.
    if (response.action !== 'go_to') {
      return { status: 'failed', message: 'Geçersiz beceri çağrısı: go_to bekleniyordu.' };
    }

    // Oyuncu yetkisi veya onayi yoksa hareket baslatilamaz.
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Oyuncu onayı olmadan go_to çalıştırılamaz.' };
    }

    // Gercek oyuncudan acik bir gitme/yonlendirme istegi gelmemisse reddet.
    if (context.player_navigation_requested === false) {
      return {
        status: 'failed',
        message: 'Gerçek oyuncunun açık gitme isteği doğrulanmadan go_to çalıştırılamaz.',
      };
    }

    // target_entity_id argumanini kontrol et.
    const rawTargetId = response.action_args['target_entity_id'];
    if (typeof rawTargetId !== 'string' || !rawTargetId.startsWith('ent_')) {
      return { status: 'failed', message: 'Geçersiz veya eksik target_entity_id.' };
    }

    const targetEntityId = rawTargetId as EntityId;
    // Hedef varligi yalnizca onaylanmis kalici hafizadan coz.
    const targetEntity = this.world.resolveApprovedEntity(targetEntityId);

    // Onayli hafizada yoksa koordinat uydurulamaz.
    if (!targetEntity) {
      return {
        status: 'failed',
        message: `Hedef kayıt (${targetEntityId}) onaylı hafızada bulunamadı; koordinat uydurulamaz.`,
      };
    }

    // Dogrulanmis dayanak olay kimligi (kanit) yoksa reddet.
    if (targetEntity.evidence_ids.length === 0) {
      return {
        status: 'failed',
        message: `Hedef kayıt (${targetEntityId}) için doğrulanmış dayanak olay kimliği yok.`,
      };
    }

    // Hedefin konumu kayitli degilse tahmin edilemez.
    if (targetEntity.position === null) {
      return {
        status: 'failed',
        message: `Hedef kaydın (${targetEntityId}) konumu bilinmiyor; koordinat tahmin edilemez.`,
      };
    }

    // Botun mevcut durumu ile hedefin dunya ve boyutunu karsilastir.
    const initialBot = this.world.getBotState();
    if (
      initialBot.world_id !== targetEntity.world_id ||
      initialBot.dimension !== targetEntity.dimension
    ) {
      return {
        status: 'failed',
        message: `Hedef (${targetEntityId}) farklı dünya veya boyutta (${targetEntity.world_id}/${targetEntity.dimension}).`,
      };
    }

    const targetPosition = targetEntity.position;
    const maxReplans = context.max_replans ?? DEFAULT_GO_TO_MAX_REPLANS;

    // Zaman asimi ve iptal sinyali korumasi altinda hareketi yurut.
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        let attempt = 0;
        let lastError: string | undefined;

        // Yeniden planlama hakki kadar rotayi dene.
        while (attempt <= maxReplans) {
          if (signal.aborted) {
            return classifyAbortSignal(signal, 'Hedefe gitme görevi iptal edildi.');
          }

          try {
            // Pathfinder ile hedefe dogru hareket et.
            await this.world.moveToPosition(targetPosition, this.arrivalRadiusBlocks, signal);
            lastError = undefined;
            break;
          } catch (err) {
            if (signal.aborted) {
              return classifyAbortSignal(signal, 'Hedefe gitme görevi iptal edildi.');
            }
            lastError = err instanceof Error ? err.message : String(err);
            attempt++;
          }
        }

        // Yeniden planlamalar tukendigi halde ulasilamadiysa hata dondur.
        if (lastError !== undefined) {
          return {
            status: 'failed' as const,
            message: `Hedefe (${targetEntityId}) güvenli yol bulunamadı (${maxReplans} yeniden planlama denendi): ${lastError}`,
          };
        }

        if (signal.aborted) {
          return classifyAbortSignal(signal, 'Hedefe gitme görevi iptal edildi.');
        }

        // Varis sonrasi bot durumunu ve boyutunu dogrula.
        const finalBot = this.world.getBotState();
        if (
          finalBot.world_id !== targetEntity.world_id ||
          finalBot.dimension !== targetEntity.dimension
        ) {
          return {
            status: 'failed' as const,
            message: 'Varışta dünya veya boyut doğrulaması başarısız oldu.',
          };
        }

        // Hedefe kalan mesafeyi hesapla ve varis yaricapinda oldugunu teyit et.
        const distance = euclideanDistance3D(finalBot.position, targetPosition);
        if (distance > this.arrivalRadiusBlocks) {
          return {
            status: 'failed' as const,
            message: `Hedefe yeterince yaklaşılamadı (${distance.toFixed(2)} > ${this.arrivalRadiusBlocks} blok).`,
          };
        }

        // Basarili varis sonucunu dondur.
        return {
          status: 'verified_success' as const,
          message: `Onaylı hedefe (${targetEntity.name}, ${targetEntityId}) ${distance.toFixed(2)} blok mesafede ulaşıldı.`,
        };
      } finally {
        // Hareket bittiginde temizlik yap.
        await this.stop();
      }
    }, context);

    return outcome.ok ? outcome.value : outcome.result;
  }

  // Pathfinder hedefini ve hareket tuslarini sifirlar.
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
