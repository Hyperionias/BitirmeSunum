/**
 * lifecycle.ts - Bot skill lifecycle manager.
 *
 * Manages timeout and cancellation (AbortController) for the active skill;
 * cancels the previous skill when a new one starts and safely shuts the bot down.
 *
 * Input: AppConfig (skill timeout) and an optional Bot object.
 * Output: SkillContext (signal, timeout, authorization) and cancel/stop operations.
 */

import type { Bot } from 'mineflayer';
import type { AppConfig } from '../config/schema.js';
import type { SkillContext } from '../skills/contracts.js';

/** Manages cancellation and timeout of the active skill. */
export class BotLifecycleManager {
  private activeAbortController: AbortController | undefined;
  private activeTimeoutId: NodeJS.Timeout | undefined;

  constructor(private readonly config: AppConfig) {}

  // Creates a new skill context; cancels the previously active skill.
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

  // Disposes the timer without aborting when a skill finishes (success/failure).
  // Cleans up only if the given signal still belongs to the active context, so a
  // newly started skill's timer is not cleared by mistake.
  disposeSkillContext(signal: AbortSignal): void {
    if (this.activeAbortController?.signal !== signal) return;
    if (this.activeTimeoutId !== undefined) {
      clearTimeout(this.activeTimeoutId);
      this.activeTimeoutId = undefined;
    }
    this.activeAbortController = undefined;
  }

  // Clears the timeout timer and cancels the active skill.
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

  // Cancels the active skill and safely shuts the bot down.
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
