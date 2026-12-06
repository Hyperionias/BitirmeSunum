/**
 * load.ts - Reads and validates configuration files.
 *
 * Reads config/app.json and config/experiments.json from the root and
 * validates them with zod schemas; overrides selected fields (server, model,
 * memory mode) with .env-based environment variables.
 *
 * Input: optional environment variables and root directory.
 * Output: validated app configuration and experiment configuration.
 *
 * Read-only; opens no bot or model connection.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appConfigSchema,
  experimentConfigSchema,
  memoryPolicySchema,
  type AgentResources,
} from './schema.js';

// Derives the repository root from this module's location.
export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

// Reads and validates the system prompt and memory policy under config/agent.
// These files drive agent behavior; edits take effect on restart.
export async function loadAgentResources(root = projectRoot): Promise<AgentResources> {
  const systemPrompt = (await readFile(join(root, 'config/agent/system-prompt.md'), 'utf8')).trim();
  if (!systemPrompt) {
    throw new Error('config/agent/system-prompt.md must not be empty.');
  }
  const memoryPolicy = memoryPolicySchema.parse(
    JSON.parse(await readFile(join(root, 'config/agent/memory-policy.json'), 'utf8')),
  );
  return { systemPrompt, memoryPolicy };
}

// Read-only startup check; opens no bot or model connection.
export async function loadConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  root = projectRoot,
) {
  // Read and validate the app configuration.
  const app = appConfigSchema.parse(JSON.parse(await readFile(join(root, 'config/app.json'), 'utf8')));
  // Read and validate the experiment configuration.
  const experiments = experimentConfigSchema.parse(
    JSON.parse(await readFile(join(root, 'config/experiments.json'), 'utf8')),
  );
  // Reads a non-empty env var, otherwise falls back to the default.
  const optional = (key: string, fallback: string | null) => env[key]?.trim() || fallback;
  // Merges app.json values with env vars and re-validates.
  const config = appConfigSchema.parse({
    ...app,
    minecraft: {
      ...app.minecraft,
      host: env['MINECRAFT_HOST'] ?? app.minecraft.host,
      port: env['MINECRAFT_PORT'] === undefined ? app.minecraft.port : Number(env['MINECRAFT_PORT']),
      bot_username: env['BOT_USERNAME'] ?? app.minecraft.bot_username,
      player_username: optional('PLAYER_USERNAME', app.minecraft.player_username),
    },
    google_ai: {
      ...app.google_ai,
      api_key: optional('GOOGLE_API_KEY', optional('ONLINE_LLM_API_KEY', app.google_ai.api_key)),
      base_url: env['GOOGLE_BASE_URL'] ?? env['ONLINE_LLM_BASE_URL'] ?? app.google_ai.base_url,
      chat_model: optional('GOOGLE_CHAT_MODEL', optional('ONLINE_LLM_MODEL', app.google_ai.chat_model)),
      embedding_model: optional('GOOGLE_EMBEDDING_MODEL', app.google_ai.embedding_model),
      request_timeout_ms: env['GOOGLE_REQUEST_TIMEOUT_MS']
        ? Number(env['GOOGLE_REQUEST_TIMEOUT_MS'])
        : app.google_ai.request_timeout_ms,
    },
    memory_mode: env['MEMORY_MODE'] ?? app.memory_mode,
  });
  // Agent behavior resources (system prompt + memory policy) are loaded too.
  const agent = await loadAgentResources(root);
  return { app: config, experiments, agent };
}
