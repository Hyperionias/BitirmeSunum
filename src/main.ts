/**
 * main.ts - Uygulamanin giris noktasi.
 *
 * Gorevi: kok dizindeki .env dosyasini yuklemek, config altindaki JSON
 * yapilandirmalari dogrulamak ve baslangic iskeleti durumunu konsola ozet
 * olarak yazmak.
 *
 * Girdi: .env dosyasi, config/app.json ve config/experiments.json.
 * Cikti: "scaffold_ready" durumunu iceren JSON; gecersiz yapilandirmada
 *        cikis kodu 1.
 *
 * Bu asama yalnizca dogrulamadir; oyun ve model baglantilari acilmaz.
 */

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from './config/load.js';

// .env dosyasini kok dizinden yukler; dosya yoksa hata vermez (quiet: true).
loadEnv({ path: join(projectRoot, '.env'), quiet: true });

// Yapilandirmayi yukler ve dogrulama ozetini konsola yazdirir.
try {
  const { app, experiments } = await loadConfiguration();
  console.log(JSON.stringify({
    status: 'scaffold_ready',
    message: 'Proje iskeleti ve yapılandırma doğrulandı. Oyun ve model bağlantıları henüz uygulanmadı.',
    memory_mode: app.memory_mode,
    planned_memory_evaluations: experiments.memory_comparison.planned_evaluations,
    feedback_experiment_separate: true,
    unresolved_settings: {
      player_username: app.minecraft.player_username === null,
      minecraft_version: app.minecraft.version === null,
      chat_model: app.ollama.chat_model === null,
      embedding_model: app.ollama.embedding_model === null,
    },
  }, null, 2));
// Gecersiz yapilandirmada hatayi bildirir ve cikis kodunu 1 yapar.
} catch (error: unknown) {
  console.error('Başlangıç yapılandırması geçersiz:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
