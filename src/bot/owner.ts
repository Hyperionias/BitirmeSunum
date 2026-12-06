/**
 * owner.ts - Authorized player check.
 *
 * Checks whether a player name matches the configured authorized player
 * (case- and whitespace-insensitive); provides a custom error class for
 * unauthorized input.
 *
 * Input: player name and AppConfig.
 * Output: boolean authorization result or UnauthorizedPlayerError.
 */

import type { AppConfig } from '../config/schema.js';

// Returns whether the given name matches the authorized player.
export function isAuthorizedPlayer(playerName: string, config: AppConfig): boolean {
  const authorizedPlayer = config.minecraft.player_username;
  if (!authorizedPlayer) return false;
  return playerName.trim().toLowerCase() === authorizedPlayer.trim().toLowerCase();
}

// Custom error class marking unauthorized player input.
export class UnauthorizedPlayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedPlayerError';
  }
}
