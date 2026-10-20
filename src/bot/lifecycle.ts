/**
 * lifecycle.ts - Bot beceri yasam dongusu yoneticisi.
 *
 * Aktif beceri icin zaman asimi ve iptal (AbortController) yonetir; yeni beceri
 * baslarken oncekini iptal eder ve gerektiginde botu guvenle kapatir.
 *
 * Girdi: AppConfig (beceri zaman asimi) ve istege bagli Bot nesnesi.
 * Cikti: SkillContext (sinyal, zaman asimi, yetki) ve iptal/durdurma islemleri.
 */

import type { Bot } from 'mineflayer';
import type { AppConfig } from '../config/schema.js';
import type { SkillContext } from '../skills/contracts.js';

/** Aktif becerinin iptal ve zaman asimini yoneten sinif. */
export class BotLifecycleManager {
  private activeAbortController: AbortController | undefined;
  private activeTimeoutId: NodeJS.Timeout | undefined;

  constructor(private readonly config: AppConfig) {}

  // Yeni beceri baglami olusturur; onceki aktif beceriyi iptal eder.
  createSkillContext(timeoutMs?: number, playerAuthorized = true): SkillContext {
    this.cancelActiveSkill('Superseded by new skill');

    const controller = new AbortController();
    this.activeAbortController = controller;
    const effectiveTimeout = timeoutMs ?? this.config.skills.timeout_ms;

    this.activeTimeoutId = setTimeout(() => {
      this.cancelActiveSkill('Skill timeout exceeded');
    }, effectiveTimeout);

    return {
      signal: controller.signal,
      timeout_ms: effectiveTimeout,
      player_authorized: playerAuthorized,
    };
  }

  // Zaman asimi zamanlayicisini temizler ve aktif beceriyi iptal eder.
  cancelActiveSkill(reason = 'Cancelled'): void {
    if (this.activeTimeoutId !== undefined) {
      clearTimeout(this.activeTimeoutId);
      this.activeTimeoutId = undefined;
    }
    if (this.activeAbortController !== undefined) {
      this.activeAbortController.abort(reason);
      this.activeAbortController = undefined;
    }
  }

  // Aktif beceriyi iptal edip botu guvenle kapattirir.
  async stopBot(bot?: Bot): Promise<void> {
    this.cancelActiveSkill('Bot stop command executed');
    if (bot) {
      try {
        bot.quit();
      } catch {
        // Safe disconnect fallback
      }
    }
  }
}
