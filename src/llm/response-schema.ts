/**
 * Zod schema for model responses.
 *
 * This module defines and validates, with Zod, the structure of responses produced by the language model.
 * Input: model response as JSON. Output: validated AgentResponse type or an error.
 * Role in the project: guarantees model output conforms to allowed skills and memory decisions.
 */
import { z } from 'zod';

// The schema only validates shape. Approval and evidence authenticity must be checked separately in the orchestrator.
// Event IDs must start with the evt_ prefix.
const eventId = z.string().regex(/^evt_.+$/);
// Candidate IDs must start with the cand_ prefix.
const candidateId = z.string().regex(/^cand_.+$/);
// Empty object schema for skills without arguments.
const emptyArgs = z.strictObject({});
// Defines allowed skills and each one's argument shape as a single discriminated union.
const actionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('none'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('stop'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('follow_player'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('go_to'), action_args: z.strictObject({
    target_entity_id: z.string().regex(/^ent_.+$/),
  }) }),
  z.strictObject({ action: z.literal('collect_oak'), action_args: z.strictObject({
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('craft'), action_args: z.strictObject({
    item: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('smelt'), action_args: z.strictObject({
    item: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('mine_block'), action_args: z.strictObject({
    block: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('eat'), action_args: z.strictObject({
    item: z.string().regex(/^[a-z0-9_]+$/).optional(),
  }) }),
  z.strictObject({ action: z.literal('place_block'), action_args: z.strictObject({
    block: z.string().regex(/^[a-z0-9_]+$/),
  }) }),
  z.strictObject({ action: z.literal('chest_transfer'), action_args: z.strictObject({
    direction: z.enum(['put', 'take']),
    item: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('attack'), action_args: z.strictObject({
    target: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('sleep'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('equip'), action_args: z.strictObject({
    item: z.string().regex(/^[a-z0-9_]+$/),
    slot: z.enum(['hand', 'off-hand', 'head', 'torso', 'legs', 'feet']).optional(),
  }) }),
  z.strictObject({ action: z.literal('give_item'), action_args: z.strictObject({
    item: z.string().regex(/^[a-z0-9_]+$/),
    count: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('use_block'), action_args: z.strictObject({
    block: z.string().regex(/^[a-z0-9_]+$/).optional(),
    state: z.enum(['open', 'close', 'toggle']).optional(),
    all: z.boolean().optional(),
  }) }),
  z.strictObject({ action: z.literal('farm'), action_args: z.strictObject({
    mode: z.enum(['harvest', 'plant']),
    crop: z.enum(['wheat', 'carrots', 'potatoes', 'beetroots']),
    count: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('fish'), action_args: z.strictObject({
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('build'), action_args: z.strictObject({
    shape: z.enum(['pillar', 'wall', 'floor', 'shelter', 'bridge']),
    block: z.string().regex(/^[a-z0-9_]+$/),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    length: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('pickup_items'), action_args: z.strictObject({
    radius: z.number().int().positive().optional(),
  }) }),
  z.strictObject({ action: z.literal('set_behavior'), action_args: z.strictObject({
    behavior: z.enum(['self_defense', 'auto_eat']),
    enabled: z.boolean(),
  }) }),
  z.strictObject({ action: z.literal('unequip'), action_args: z.strictObject({
    slot: z.enum(['all', 'armor', 'head', 'torso', 'legs', 'feet', 'hand', 'off-hand']).optional(),
  }) }),
  z.strictObject({ action: z.literal('forget_memory'), action_args: z.strictObject({
    target: z.string().regex(/^(all|ent_.+)$/),
  }) }),
  z.strictObject({ action: z.literal('approach'), action_args: z.strictObject({
    target: z.string().regex(/^[a-z0-9_]+$/),
  }) }),
  z.strictObject({ action: z.literal('look_at'), action_args: z.strictObject({
    target: z.string().regex(/^[a-z0-9_]+$/).optional(),
    keep: z.boolean().optional(),
  }) }),
  z.strictObject({ action: z.literal('find'), action_args: z.strictObject({
    target: z.string().regex(/^[a-z0-9_]+$/),
    radius: z.number().int().min(16).max(256).optional(),
  }) }),
  z.strictObject({ action: z.literal('deposit'), action_args: z.strictObject({
    chest_entity_id: z.string().regex(/^ent_.+$/),
  }) }),
]);

// Defines the possible decisions about a memory candidate and each decision's required fields.
const memoryDecision = z.discriminatedUnion('decision', [
  z.strictObject({ candidate_id: z.null(), decision: z.literal('none'),
    requires_confirmation: z.literal(false), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('ask_confirmation'),
    requires_confirmation: z.literal(true), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('skip_candidate'),
    requires_confirmation: z.literal(false), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('direct_approve'),
    requires_confirmation: z.literal(false), reason: z.string() }),
]);

// Full model response schema; action/action_args consistency is also checked.
export const agentResponseSchema = z.strictObject({
  reply: z.string().min(1),
  evidence_ids: z.array(eventId),
  action: z.enum(['none', 'follow_player', 'go_to', 'collect_oak', 'deposit', 'craft', 'smelt', 'mine_block', 'eat', 'place_block', 'chest_transfer', 'attack', 'sleep', 'equip', 'give_item', 'use_block', 'farm', 'fish', 'build', 'pickup_items', 'set_behavior', 'unequip', 'forget_memory', 'approach', 'look_at', 'find', 'stop']),
  action_args: z.record(z.string(), z.unknown()),
  memory_decision: memoryDecision,
}).superRefine((response, context) => {
  // Skill/argument matching is additionally validated via actionSchema.
  const result = actionSchema.safeParse({ action: response.action, action_args: response.action_args });
  if (!result.success) {
    context.addIssue({ code: 'custom', path: ['action_args'], message: 'Skill arguments do not match the schema.' });
  }
});

// The AgentResponse type is derived from the schema; external code uses this type.
export type AgentResponse = z.infer<typeof agentResponseSchema>;
export type { PolicyAction } from '../domain/types.js';