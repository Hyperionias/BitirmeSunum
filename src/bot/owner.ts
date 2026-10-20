/**
 * owner.ts - Yetkili oyuncu dogrulamasi.
 *
 * Bir oyuncu adinin yapilandirmadaki yetkili oyuncuyla eslesip eslesmedigini
 * (buyuk/kucuk harf ve bosluk duyarsiz) denetler; yetkisiz giris icin ozel
 * hata sinifi saglar.
 *
 * Girdi: oyuncu adi ve AppConfig.
 * Cikti: boolean yetki sonucu veya UnauthorizedPlayerError.
 */

import type { AppConfig } from '../config/schema.js';

// Verilen adin yetkili oyuncuyla eslesip eslesmedigini dondurur.
export function isAuthorizedPlayer(playerName: string, config: AppConfig): boolean {
  const authorizedPlayer = config.minecraft.player_username;
  if (!authorizedPlayer) return false;
  return playerName.trim().toLowerCase() === authorizedPlayer.trim().toLowerCase();
}

// Yetkisiz oyuncu girisini isaretleyen ozel hata sinifi.
export class UnauthorizedPlayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedPlayerError';
  }
}
