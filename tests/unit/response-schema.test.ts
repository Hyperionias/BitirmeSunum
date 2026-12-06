/**
 * response-schema.test.ts
 *
 * This file tests JSON schema validation of the agent response.
 * Covered module: src/llm/response-schema.js (agentResponseSchema).
 * Verifies that disallowed actions, extra fields and missing confirmation info are rejected.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentResponseSchema } from '../../src/llm/response-schema.js';

// A shared, valid agent response sample for schema validation.
const response = {
  reply: "I don't know this location.", evidence_ids: [], action: 'none', action_args: {},
  memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'No evidence.' },
};

// Disallowed actions and extra fields are rejected by the schema.
test('Disallowed actions and extra fields are rejected', () => {
  assert.equal(agentResponseSchema.safeParse(response).success, true);
  assert.equal(agentResponseSchema.safeParse({ ...response, action: 'run_shell' }).success, false);
  assert.equal(agentResponseSchema.safeParse({ ...response, code: 'process.exit()' }).success, false);
  assert.equal(agentResponseSchema.safeParse({ ...response, action: 'go_to', action_args: { x: 1, y: 2, z: 3 } }).success, false);
});

// A confirmation question requires a candidate id and the confirmation flag; rejected if missing.
test('A confirmation question requires a candidate id and confirmation flag', () => {
  assert.equal(agentResponseSchema.safeParse({ ...response, memory_decision: {
    candidate_id: 'cand_fixture', decision: 'ask_confirmation', requires_confirmation: false, reason: 'Important place.',
  } }).success, false);
});
