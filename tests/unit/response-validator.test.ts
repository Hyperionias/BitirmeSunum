/**
 * response-validator.test.ts - Model response validation unit tests.
 *
 * This file tests the src/llm/response-validator.ts module:
 *   - validateAgentResponse checking every field of the model response,
 *   - presence of the reply, evidence_ids, action, action_args, memory_decision fields,
 *   - evidence check when line of sight is required (require_line_of_sight),
 *   - validation of allowed actions and their required parameters (target_entity_id, count, chest_entity_id).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AppConfig } from '../../src/config/schema.js';
import { validateAgentResponse } from '../../src/llm/response-validator.js';

describe('validateAgentResponse', () => {
  // Base configuration object for the tests.
  const config: AppConfig = {
    schema_version: '1.0',
    minecraft: {
      host: 'localhost',
      port: 25565,
      bot_username: 'bot',
      player_username: null,
      version: null,
      auth: 'offline',
    },
    google_ai: {
      api_key: 'test-key',
      base_url: 'https://generativelanguage.googleapis.com/v1beta',
      chat_model: null,
      embedding_model: null,
      request_timeout_ms: 5000,
    },
    observation: {
      max_distance_blocks: 20,
      require_line_of_sight: true,
    },
    skills: {
      timeout_ms: 10000,
      max_replans: 3,
    },
    memory_mode: 'M0',
    pretest_settings_frozen: false,
  };

  // Verifies that a complete, schema-conforming response is accepted as valid.
  it('should return valid: true for a well-formed response', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, true);
  });

  // Tests that validation fails when reply is missing.
  it('should return valid: false for missing reply', () => {
    const response = {
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('reply')));
  });

  // Tests that validation fails when evidence_ids is missing.
  it('should return valid: false for missing evidence_ids', () => {
    const response = {
      reply: 'Hello, world!',
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('evidence_ids')));
  });

  // Tests that an error is detected when action is missing.
  it('should return valid: false for missing action', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('action')));
  });

  // Tests that an error is detected when action_args is missing.
  it('should return valid: false for missing action_args', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('action_args')));
  });

  // Tests that an error is detected when memory_decision is missing.
  it('should return valid: false for missing memory_decision', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('memory_decision')));
  });

  // Verifies rejection when candidate_id is missing in memory_decision.
  it('should return valid: false for missing candidate_id in memory_decision', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        decision: 'ask_confirmation',
        requires_confirmation: true,
        reason: 'Candidate needs confirmation',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('candidate_id')));
  });

  // Tests rejection when decision is missing in memory_decision.
  it('should return valid: false for missing decision in memory_decision', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('decision')));
  });

  // Verifies rejection when requires_confirmation is missing in memory_decision.
  it('should return valid: false for missing requires_confirmation in memory_decision', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('requires_confirmation')));
  });

  // Tests rejection when the reason text is missing in memory_decision.
  it('should return valid: false for missing reason in memory_decision', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('reason')));
  });

  // Tests that empty evidence_ids is rejected when line of sight is required.
  it('should return valid: false for empty evidence_ids when require_line_of_sight is true', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('Missing evidence')));
  });

  // Verifies that empty evidence_ids is accepted when line of sight is not required.
  it('should return valid: true for empty evidence_ids when require_line_of_sight is false', () => {
    const configWithoutLineOfSight = { ...config, observation: { ...config.observation, require_line_of_sight: false as any } } as any;
    const response = {
      reply: 'Hello, world!',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, configWithoutLineOfSight);
    assert.strictEqual(result.valid, true);
  });

  // Verifies that an invalid action name outside the allowed skills is rejected.
  it('should return valid: false for invalid action', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'invalid_action',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('action')));
  });

  // Tests rejection when target_entity_id is missing in a go_to action.
  it('should return valid: false for missing target_entity_id in go_to action_args', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'go_to',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('target_entity_id')));
  });

  // Tests rejection when count is negative or invalid in a collect_oak action.
  it('should return valid: false for invalid count in collect_oak action_args', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'collect_oak',
      action_args: { count: -1 },
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('count')));
  });

  // Tests rejection when chest_entity_id is missing in a deposit action.
  it('should return valid: false for missing chest_entity_id in deposit action_args', () => {
    const response = {
      reply: 'Hello, world!',
      evidence_ids: ['evt_1'],
      action: 'deposit',
      action_args: {},
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'No candidates available',
      },
    };

    const result = validateAgentResponse(response, config);
    assert.strictEqual(result.valid, false);
    assert.ok(Array.isArray(result.errors));
    assert.ok(result.errors.some(err => err.includes('chest_entity_id')));
  });

  // In M0 mode, empty evidence_ids must be valid even with the line-of-sight rule on.
  it('should accept empty evidence_ids in M0 mode even with require_line_of_sight', () => {
    const response = {
      reply: 'Ok.',
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'M0' },
    };
    const result = validateAgentResponse(response, config, undefined, 'M0');
    assert.strictEqual(result.valid, true);
  });

  // In M0 mode, sending evidence must be rejected.
  it('should reject non-empty evidence_ids in M0 mode', () => {
    const response = {
      reply: 'Ok.',
      evidence_ids: ['evt_1'],
      action: 'none',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'M0' },
    };
    const result = validateAgentResponse(response, config, undefined, 'M0');
    assert.strictEqual(result.valid, false);
  });
});
