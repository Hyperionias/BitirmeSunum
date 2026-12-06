/**
 * main.ts - Application entry point.
 *
 * Loads the root .env file, validates the JSON configs under config and
 * prints a summary of the scaffold status to the console.
 *
 * Input: .env file, config/app.json and config/experiments.json.
 * Output: JSON containing the "scaffold_ready" status; exit code 1 on
 *        invalid configuration.
 *
 * This stage only validates; no game or model connections are opened.
 */

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from './config/load.js';

// Loads .env from the root; does not fail if missing (quiet: true).
loadEnv({ path: join(projectRoot, '.env'), quiet: true });

// Loads the configuration and prints the validation summary.
try {
  const { app, experiments } = await loadConfiguration();
  console.log(JSON.stringify({
    status: 'ready',
    message: 'Configuration and agent resources validated. Use `npm run live:dashboard`, `npm run exp:train`, or `npm run exp:memory` to run.',
    memory_mode: app.memory_mode,
    chat_model: app.google_ai.chat_model,
    embedding_model: app.google_ai.embedding_model,
    planned_memory_evaluations: experiments.memory_comparison.planned_evaluations,
    feedback_experiment_separate: true,
    unresolved_settings: {
      player_username: app.minecraft.player_username === null,
      minecraft_version: app.minecraft.version === null,
      chat_model: app.google_ai.chat_model === null,
      embedding_model: app.google_ai.embedding_model === null,
      google_api_key: app.google_ai.api_key === null,
    },
  }, null, 2));
// On invalid configuration, reports the error and sets exit code 1.
} catch (error: unknown) {
  console.error('Startup configuration is invalid:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
