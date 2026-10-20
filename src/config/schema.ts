/**
 * schema.ts - Yapilandirma dosyalarinin zod semalari.
 *
 * config/app.json ve config/experiments.json iceriklerinin tip ve alan
 * kurallarini tanimlar; sema disi alanlari reddeder (strictObject). Buradan
 * turetilen TypeScript tipleri tum projede kullanilir.
 *
 * Girdi: JSON nesneleri.
 * Cikti: dogrulanmis AppConfig ve ExperimentConfig tipleri.
 */

import { z } from 'zod';

// Izinli hafiza kipleri: M0, M1, M2.
export const memoryModeSchema = z.enum(['M0', 'M1', 'M2']);
// Bos olmayan metin alanlari icin ortak kural.
const nonempty = z.string().trim().min(1);

// config/app.json icin sema: minecraft, ollama, gozlem, beceri ve hafiza ayarlari.
export const appConfigSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  // Sunucu ve oyuncu/kullanici adi ayarlari.
  minecraft: z.strictObject({
    host: nonempty,
    port: z.number().int().min(1).max(65535),
    bot_username: nonempty,
    player_username: nonempty.nullable(),
    version: nonempty.nullable(),
    auth: z.enum(['offline', 'microsoft']),
  }),
  // Yerel dil modeli ve embedding servisi ayarlari.
  ollama: z.strictObject({
    base_url: z.url(),
    chat_model: nonempty.nullable(),
    embedding_model: nonempty.nullable(),
    request_timeout_ms: z.number().int().positive(),
  }),
  // Dunya gozlem sinirlari.
  observation: z.strictObject({
    max_distance_blocks: z.number().positive(),
    require_line_of_sight: z.literal(true),
  }),
  // Beceri zaman asimi ve yeniden planlama siniri.
  skills: z.strictObject({
    timeout_ms: z.number().int().positive(),
    max_replans: z.number().int().nonnegative(),
  }),
  memory_mode: memoryModeSchema,
  pretest_settings_frozen: z.boolean(),
});

// config/experiments.json icin sema: hafiza ve geri bildirim deney tasarimi.
export const experimentConfigSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  random_seed: z.number().int().nonnegative(),
  // M0/M1/M2 karsilastirma tasarimi.
  memory_comparison: z.strictObject({
    methods: z.tuple([z.literal('M0'), z.literal('M1'), z.literal('M2')]),
    scenarios: z.tuple([z.literal('S1'), z.literal('S2'), z.literal('S3'), z.literal('S4')]),
    repetitions: z.literal(3),
    planned_evaluations: z.literal(36),
    recent_messages: z.literal(6),
    shared_memory_budget_tokens: z.literal(700),
    shared_verified_snapshot: z.literal(true),
    shared_embedding_model: z.literal(true),
    shared_update_rules: z.literal(true),
    graph: z.strictObject({
      seed_top_k: z.number().int().positive(),
      max_hops: z.number().int().min(1).max(2),
      max_candidate_relations: z.number().int().positive(),
    }),
  }),
  // F0/F1 geri bildirim politika karsilastirmasi.
  feedback_comparison: z.strictObject({
    methods: z.tuple([z.literal('F0'), z.literal('F1')]),
    separate_from_memory_comparison: z.literal(true),
    dataset_target: z.strictObject({
      train: z.literal(30), development: z.literal(10), test: z.literal(20),
    }),
    update_policy_during_test: z.literal(false),
    requires_frozen_policy: z.literal(true),
  }),
});

// Sema tiplerini dis modullere kolay kullanim icin turet.
export type MemoryMode = z.infer<typeof memoryModeSchema>;
export type AppConfig = z.infer<typeof appConfigSchema>;
export type ExperimentConfig = z.infer<typeof experimentConfigSchema>;
