/**
 * load.ts - Yapilandirma dosyalarini okur ve dogrular.
 *
 * Kok dizindeki config/app.json ve config/experiments.json dosyalarini okuyup
 * zod semalariyla dogrular; .env tabanli ortam degiskenleriyle seckin alanlari
 * (sunucu, model, hafiza kipi) uzerine yazar.
 *
 * Girdi: istege bagli ortam degiskenleri ve kok dizin.
 * Cikti: dogrulanmis app yapilandirmasi ve deney yapilandirmasi.
 *
 * Bu islem salt okunurdur; bot veya model baglantisi acmaz.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appConfigSchema, experimentConfigSchema } from './schema.js';

// Deponun kok dizinini bu modulun konumundan turetir.
export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

// Salt okunur başlangıç kontrolü; bot veya model bağlantısı açmaz.
export async function loadConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  root = projectRoot,
) {
  // Uygulama yapilandirmasini oku ve dogrula.
  const app = appConfigSchema.parse(JSON.parse(await readFile(join(root, 'config/app.json'), 'utf8')));
  // Deney yapilandirmasini oku ve dogrula.
  const experiments = experimentConfigSchema.parse(
    JSON.parse(await readFile(join(root, 'config/experiments.json'), 'utf8')),
  );
  // Bos olmayan ortam degiskenini okur, yoksa varsayilana duser.
  const optional = (key: string, fallback: string | null) => env[key]?.trim() || fallback;
  // app.json degerlerini ortam degiskenleriyle birlestirip yeniden dogrular.
  const config = appConfigSchema.parse({
    ...app,
    minecraft: {
      ...app.minecraft,
      host: env['MINECRAFT_HOST'] ?? app.minecraft.host,
      port: env['MINECRAFT_PORT'] === undefined ? app.minecraft.port : Number(env['MINECRAFT_PORT']),
      bot_username: env['BOT_USERNAME'] ?? app.minecraft.bot_username,
      player_username: optional('PLAYER_USERNAME', app.minecraft.player_username),
    },
    ollama: {
      ...app.ollama,
      base_url: env['OLLAMA_BASE_URL'] ?? app.ollama.base_url,
      chat_model: optional('OLLAMA_CHAT_MODEL', app.ollama.chat_model),
      embedding_model: optional('OLLAMA_EMBEDDING_MODEL', app.ollama.embedding_model),
    },
    memory_mode: env['MEMORY_MODE'] ?? app.memory_mode,
  });
  return { app: config, experiments };
}
