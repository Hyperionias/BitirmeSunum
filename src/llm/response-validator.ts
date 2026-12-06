/**
 * Model response validator.
 *
 * This module checks the language model's response step by step: first evidence,
 * then action and arguments, finally the Zod schema.
 * Input: raw model response, app config and the set of valid evidence IDs.
 * Output: ResponseValidationResult (validity, errors and validated data if any).
 * Role in the project: final gate checking model output against the experiment rules.
 */
import { agentResponseSchema, type AgentResponse } from './response-schema.js';
import type { AppConfig } from '../config/schema.js';
import type { MemoryMode } from '../domain/types.js';

// Interface carrying the validation result; on error valid=false and errors is filled.
export interface ResponseValidationResult {
  readonly valid: boolean;
  readonly errors?: string[] | undefined;
  readonly data?: AgentResponse | undefined;
}

// Validates the raw response in rule order; returns errors if problems are found.
export function validateAgentResponse(
  response: unknown,
  config: AppConfig,
  validEvidenceIds?: ReadonlySet<string>,
  memoryMode?: MemoryMode,
): ResponseValidationResult {
  // Collected errors accumulate in this array.
  const errors: string[] = [];
  // any is used to safely access unknown fields.
  const r = response as any;

  // 1. Evidence check
  const evidenceIds = r?.evidence_ids;
  // Persistent memory retrieval is off in M0 mode; per guards.ts evidence_ids must be empty.
  const isM0 = memoryMode === 'M0';
  // If the line-of-sight rule is on (except M0), at least one evidence ID is required.
  const requiredEvidenceCount = !isM0 && config.observation.require_line_of_sight ? 1 : 0;

  // Evidence array missing or shorter than required; record an error.
  if (!Array.isArray(evidenceIds) || evidenceIds.length < requiredEvidenceCount) {
    errors.push('Missing evidence');
  }
  // Sending evidence in M0 mode violates the rules.
  if (isM0 && Array.isArray(evidenceIds) && evidenceIds.length > 0) {
    errors.push('evidence_ids must be empty in M0 mode');
  }

  // If a valid set was given, filter out unknown evidence IDs.
  if (validEvidenceIds && Array.isArray(evidenceIds) && evidenceIds.length > 0) {
    const invalidIds = evidenceIds.filter(id => !validEvidenceIds.has(id));
    if (invalidIds.length > 0) {
      errors.push(`Evidence error: Unknown or unretrieved evidence IDs: ${invalidIds.join(', ')}`);
    }
  }

  // 2. Action and argument checks
  // Action name and argument object are read separately.
  const action = r?.action;
  const args = r?.action_args;

  // The action is valid if it is in the allowed list.
  if (typeof action !== 'string' || !['none', 'follow_player', 'go_to', 'collect_oak', 'deposit', 'craft', 'smelt', 'mine_block', 'eat', 'place_block', 'chest_transfer', 'attack', 'sleep', 'equip', 'give_item', 'use_block', 'farm', 'fish', 'build', 'pickup_items', 'set_behavior', 'unequip', 'forget_memory', 'approach', 'look_at', 'find', 'stop'].includes(action)) {
    errors.push('Invalid action value');
  }

  // Each skill validates its own required arguments.
  switch (action) {
    case 'go_to':
      // go_to requires a target entity ID.
      if (!args?.target_entity_id || typeof args.target_entity_id !== 'string') {
        errors.push('Action argument "target_entity_id" missing or invalid');
      }
      break;
    case 'collect_oak':
      // collect_oak requires a positive number.
      if (typeof args?.count !== 'number' || args.count <= 0) {
        errors.push('Action argument "count" missing or invalid');
      }
      break;
    case 'chest_transfer':
      if (args?.direction !== 'put' && args?.direction !== 'take') {
        errors.push('Action argument "direction" missing or invalid');
      }
      if (typeof args?.item !== 'string' || !/^[a-z0-9_]+$/.test(args.item)) {
        errors.push('Action argument "item" missing or invalid');
      }
      break;
    case 'attack':
      if (typeof args?.target !== 'string' || !/^[a-z0-9_]+$/.test(args.target)) {
        errors.push('Action argument "target" missing or invalid');
      }
      break;
    case 'equip':
    case 'give_item':
      if (typeof args?.item !== 'string' || !/^[a-z0-9_]+$/.test(args.item)) {
        errors.push('Action argument "item" missing or invalid');
      }
      break;
    case 'farm':
      if (args?.mode !== 'harvest' && args?.mode !== 'plant') {
        errors.push('Action argument "mode" missing or invalid');
      }
      if (!['wheat', 'carrots', 'potatoes', 'beetroots'].includes(args?.crop)) {
        errors.push('Action argument "crop" missing or invalid');
      }
      break;
    case 'fish':
      if (typeof args?.count !== 'number' || args.count <= 0) {
        errors.push('Action argument "count" missing or invalid');
      }
      break;
    case 'build':
      if (!['pillar', 'wall', 'floor', 'shelter', 'bridge'].includes(args?.shape)) {
        errors.push('Action argument "shape" missing or invalid');
      }
      if (typeof args?.block !== 'string' || !/^[a-z0-9_]+$/.test(args.block)) {
        errors.push('Action argument "block" missing or invalid');
      }
      break;
    case 'set_behavior':
      if (args?.behavior !== 'self_defense' && args?.behavior !== 'auto_eat') {
        errors.push('Action argument "behavior" missing or invalid');
      }
      if (typeof args?.enabled !== 'boolean') {
        errors.push('Action argument "enabled" missing or invalid');
      }
      break;
    case 'place_block':
      if (typeof args?.block !== 'string' || !/^[a-z0-9_]+$/.test(args.block)) {
        errors.push('Action argument "block" missing or invalid');
      }
      break;
    case 'mine_block':
      if (typeof args?.block !== 'string' || !/^[a-z0-9_]+$/.test(args.block)) {
        errors.push('Action argument "block" missing or invalid');
      }
      if (typeof args?.count !== 'number' || args.count <= 0) {
        errors.push('Action argument "count" missing or invalid');
      }
      break;
    case 'smelt':
    case 'craft':
      // craft requires an item name and a positive count.
      if (typeof args?.item !== 'string' || !/^[a-z0-9_]+$/.test(args.item)) {
        errors.push('Action argument "item" missing or invalid');
      }
      if (typeof args?.count !== 'number' || args.count <= 0) {
        errors.push('Action argument "count" missing or invalid');
      }
      break;
    case 'deposit':
      // deposit requires a chest entity ID.
      if (!args?.chest_entity_id || typeof args.chest_entity_id !== 'string') {
        errors.push('Action argument "chest_entity_id" missing or invalid');
      }
      break;
  }

  // 3. Schema validation
  // Finally the Zod schema checks all fields together.
  const result = agentResponseSchema.safeParse(response);
  if (!result.success) {
    // Each schema issue is added to the error list with its path and message.
    for (const issue of result.error.issues) {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
  }

  // Invalid if there are errors; otherwise return a valid result with validated data.
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: result.data };
}
