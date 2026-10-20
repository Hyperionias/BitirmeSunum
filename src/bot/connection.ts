/**
 * connection.ts - Mineflayer bot baglantisini acar.
 *
 * Yapilandirmadaki Minecraft sunucu bilgilerini (host, port, kullanici adi,
 * kimlik dogrulama, surum) createBot seceneklerine cevirir ve botu olusturur.
 *
 * Girdi: AppConfig ve istege bagli bot uretici fabrika.
 * Cikti: Mineflayer Bot nesnesi.
 */

import { createBot, type Bot } from 'mineflayer';
import type { AppConfig } from '../config/schema.js';

/** createBot secenekleriyle bir Bot ureten fabrika imzasi. */
export type BotFactory = (options: Parameters<typeof createBot>[0]) => Bot;

// Yapilandirmayi createBot seceneklerine cevirir ve botu olusturur.
export function createBotConnection(config: AppConfig, factory: BotFactory = createBot): Bot {
  const options: Parameters<typeof createBot>[0] = {
    host: config.minecraft.host,
    port: config.minecraft.port,
    username: config.minecraft.bot_username,
    auth: config.minecraft.auth,
  };

  // Surum ancak belirlenmisse seceneklere eklenir.
  if (config.minecraft.version !== null) {
    options.version = config.minecraft.version;
  }

  return factory(options);
}
