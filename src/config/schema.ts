/**
 * schema.ts - Zod schemas for configuration files.
 *
 * Defines type and field rules for config/app.json and config/experiments.json;
 * rejects unknown fields (strictObject). TypeScript types derived here are
 * used across the project.
 *
 * Input: JSON objects.
 * Output: validated AppConfig and ExperimentConfig types.
 */

import { z } from 'zod';

// Allowed memory modes: M0, M1, M2.
export const memoryModeSchema = z.enum(['M0', 'M1', 'M2']);
// Shared rule for non-empty text fields.
const nonempty = z.string().trim().min(1);

// Schema for config/app.json: minecraft, google_ai, observation, skill and memory settings.
export const appConfigSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  // Server and player/username settings.
  minecraft: z.strictObject({
    host: nonempty,
    port: z.number().int().min(1).max(65535),
    bot_username: nonempty,
    player_username: nonempty.nullable(),
    version: nonempty.nullable(),
    auth: z.enum(['offline', 'microsoft']),
  }),
  // Google AI (Gemini) service settings (Cloud API).
  google_ai: z.strictObject({
    api_key: nonempty.nullable(),
    base_url: z.url(),
    chat_model: nonempty.nullable(),
    embedding_model: nonempty.nullable(),
    request_timeout_ms: z.number().int().positive(),
  }),
  // World observation limits.
  observation: z.strictObject({
    max_distance_blocks: z.number().positive(),
    require_line_of_sight: z.literal(true),
  }),
  // Skill timeout and replan limit.
  skills: z.strictObject({
    timeout_ms: z.number().int().positive(),
    max_replans: z.number().int().nonnegative(),
  }),
  memory_mode: memoryModeSchema,
  pretest_settings_frozen: z.boolean(),
});

// Schema for config/experiments.json: memory and feedback experiment design.
export const experimentConfigSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  random_seed: z.number().int().nonnegative(),
  // M0/M1/M2 comparison design.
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
  // F0/F1 feedback policy comparison.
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

// Schema for config/agent/memory-policy.json: direct approval phrases, reward
// table and bandit hyperparameters. Unknown extra fields are allowed.
export const memoryPolicySchema = z.object({
  schema_version: z.literal('1.0'),
  policy_version: nonempty,
  allowed_actions: z.array(z.enum(['ask_confirmation', 'skip_candidate'])).min(1),
  direct_approval_phrases: z.array(nonempty).min(1),
  reward_table: z.strictObject({
    important_and_asked: z.number(),
    important_and_skipped: z.number(),
    unimportant_and_skipped: z.number(),
    unimportant_and_asked: z.number(),
  }),
  dataset_target: z.strictObject({
    train: z.number().int().nonnegative(),
    development: z.number().int().nonnegative(),
    test: z.number().int().nonnegative(),
  }),
  algorithm: z.object({
    name: z.literal('tabular_contextual_bandit'),
    selection: z.literal('epsilon_greedy'),
    epsilon_start: z.number().min(0).max(1),
    epsilon_min: z.number().min(0).max(1),
    epsilon_decay: z.number().gt(0).max(1),
    random_seed: z.number().int().nonnegative(),
  }),
  safety: z.object({
    may_write_memory_without_confirmation: z.literal(false),
    may_read_hidden_world_state: z.literal(false),
    update_policy_during_test: z.literal(false),
  }),
});

// Derive schema types for easy use by other modules.
export type MemoryMode = z.infer<typeof memoryModeSchema>;
export type AppConfig = z.infer<typeof appConfigSchema>;
export type ExperimentConfig = z.infer<typeof experimentConfigSchema>;
export type MemoryPolicyConfig = z.infer<typeof memoryPolicySchema>;

// Agent behavior resources read from disk at runtime.
export interface AgentResources {
  readonly systemPrompt: string;
  readonly memoryPolicy: MemoryPolicyConfig;
}
