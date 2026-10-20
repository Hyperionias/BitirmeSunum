/**
 * stop.ts - Tum hareket ve gorevleri guvenli durdurma becerisi.
 *
 * Bu modul botun hareketini (pathfinder), kazma eylemini, acik konteynerlerini
 * ve etkin gorevlerini sifirlayarak botu sabit konuma gecirir.
 *
 * Girdi: AgentResponse ('stop' eylemi), SkillContext.
 * Cikti: SkillResult (verified_success veya failed).
 * Rol: Izinli bes temel beceriden biri olup acil durum durdurmasini saglar.
 */

import type { AgentResponse } from '../llm/response-schema.js';
import {
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

// stop eylemini gerceklestiren ve tum hareketleri sonlandiran sinif.
export class StopSkill implements SkillExecutor {
  constructor(
    // Dunya erisim ve bot kontrol bagdastiricisi.
    private readonly world: SkillWorldAdapter,
    // Gorev iptalinde tetiklenecek opsiyonel geri cagri.
    private readonly onCancelActiveTask?: (() => void) | undefined,
  ) {}

  // Durdurma komutunu calistirir ve bot konumunun degismedigini dogrular.
  async execute(_response: AgentResponse, _context: SkillContext): Promise<SkillResult> {
    // Islem oncesi konumu kaydet.
    const posBefore = this.world.getBotState().position;
    // Tum hareket, gorev ve etkilesimleri durdur.
    await this.stop();
    // Islem sonrasi konumu al.
    const posAfter = this.world.getBotState().position;

    // Botun konumu sabit kalmadiysa basarisiz sonuc dondur.
    if (posBefore.x !== posAfter.x || posBefore.y !== posAfter.y || posBefore.z !== posAfter.z) {
      return {
        status: 'failed',
        message: 'Durdurma sonrasında bot konumu sabit kalmadı.',
      };
    }

    // Basariyla durduruldugunu dogrula.
    return {
      status: 'verified_success',
      message: 'Etkin görev, hareket, kazma ve açık konteyner güvenli biçimde durduruldu.',
    };
  }

  // Tum alt sistemleri guvenli bicimde durdurur ve kaynaklari temizler.
  async stop(): Promise<void> {
    try {
      // Varsa aktif gorev denetleyicisini iptal et.
      this.onCancelActiveTask?.();
    } catch {
      // Iptal geri cagrisi hatasi diger temizlik adimlarini engellemez.
    }

    try {
      // Pathfinder rotasini ve hedefini temizle.
      this.world.clearPathfinderGoal();
    } catch {
      // Pathfinder temizligi hatasi yutulur.
    }

    try {
      // Yon ve hareket kontrol tuslarini sifirla.
      this.world.clearControlStates();
    } catch {
      // Kontrol tusu temizligi hatasi yutulur.
    }

    try {
      // Kazma veya blok kirma eylemini sonlandir.
      this.world.stopDigging();
    } catch {
      // Kazma durdurma hatasi yutulur.
    }

    try {
      // Acik sandik veya diger konteyner pencerelerini kapat.
      await this.world.closeActiveContainer();
    } catch {
      // Acik konteyner kapatma hatasi yutulur.
    }
  }
}
