/**
 * M0 hafiza getirme baglami (yalnizca guncel durum ve son mesajlar).
 *
 * Bu modul, kalici hafiza kullanmadan; botun anlik durumu ile son konusma
 * mesajlarini derleyerek dile modele verilecek M0Context uretir.
 *
 * Girdi: bot durumu (world, dimension, konum) ve son mesajlar.
 * Cikti: M0Context (botState, recentMessages, formattedRecentPrompt).
 * Projedeki rolu: deneyde kalici hafizasiz temel (baseline) yontemdir.
 */
import type { RecentMessages } from '../../conversation/recent-messages.js';
import type { Position } from '../../domain/types.js';

/**
 * M0 yontemi icin derlenen baglam: bot durumu ve birlestirilmis son mesajlar.
 */
export interface M0Context {
  readonly botState: {
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
  };
  readonly recentMessages: readonly string[];
  readonly formattedRecentPrompt: string;
}

/**
 * Bot durumu ile son mesajlari alip M0 icin metin baglami olusturur.
 */
export function buildM0RetrievalContext(
  botState: { world_id: string; dimension: string; position: Position },
  recentMessages: RecentMessages | readonly string[],
): M0Context {
  let messages: readonly string[];
  let formatted: string;

  // Girdi duz bir dizi ise her mesaji [MESAJ] onekiyle tek metne birlestirir.
  if (Array.isArray(recentMessages)) {
    messages = recentMessages;
    formatted = messages.map(m => `[MESAJ]: ${m}`).join('\n');
  // Girdi RecentMessages nesnesi ise kendi formatlama yontemlerini kullanir.
  } else {
    messages = (recentMessages as RecentMessages).getRecentMessages();
    formatted = (recentMessages as RecentMessages).formatForPrompt();
  }

  return {
    botState,
    recentMessages: messages,
    formattedRecentPrompt: formatted,
  };
}
