/**
 * connection.ts - Opens the Mineflayer bot connection.
 *
 * Converts the configured Minecraft server details (host, port, username,
 * auth, version) into createBot options and creates the bot.
 *
 * Input: AppConfig and an optional bot factory.
 * Output: Mineflayer Bot object.
 */

import { createBot, type Bot } from 'mineflayer';
import type { AppConfig } from '../config/schema.js';

/** Factory signature that creates a Bot from createBot options. */
export type BotFactory = (options: Parameters<typeof createBot>[0]) => Bot;

// Converts the config into createBot options and creates the bot.
export function createBotConnection(config: AppConfig, factory: BotFactory = createBot): Bot {
  const options: Parameters<typeof createBot>[0] = {
    host: config.minecraft.host,
    port: config.minecraft.port,
    username: config.minecraft.bot_username,
    auth: config.minecraft.auth,
  };

  // Version is added only if specified.
  if (config.minecraft.version !== null) {
    options.version = config.minecraft.version;
  }

  return factory(options);
}
