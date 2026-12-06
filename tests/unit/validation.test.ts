/**
 * validation.test.ts - Memory candidate validation logic unit tests.
 *
 * This file tests the CandidateValidator class of src/memory/validation.ts:
 *   - rejection of persistent candidates in M0 mode (M0 uses only recent messages).
 *   - rejection of invalid candidate_id prefixes (anything other than cand_).
 *   - rejection of candidates missing evidence event ids (evidence_ids).
 *   - preventing persistent positions from being written without player approval.
 *   - acceptance of valid approved, evidence-backed candidates.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import type { MemoryCandidate } from '../../src/domain/types.js';
import { CandidateValidator } from '../../src/memory/validation.js';

describe('CandidateValidator Tests', () => {
  // Sample configuration object for the tests.
  const mockConfig: AppConfig = {
    schema_version: '1.0',
    minecraft: { host: 'localhost', port: 25565, bot_username: 'bot', player_username: null, version: null, auth: 'offline' },
    google_ai: { base_url: 'https://generativelanguage.googleapis.com/v1beta', api_key: 'test-key', chat_model: null, embedding_model: null, request_timeout_ms: 10000 },
    observation: { max_distance_blocks: 16, require_line_of_sight: true },
    skills: { timeout_ms: 30000, max_replans: 2 },
    memory_mode: 'M1',
    pretest_settings_frozen: false,
  };

  const validator = new CandidateValidator(mockConfig);

  // Since M0 uses no persistent memory, every persistent candidate must be rejected.
  it('rejects persistent candidates in M0 mode', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_1',
      created_from_event_ids: ['evt_1'],
      candidate_type: 'resource_location',
      summary: 'Diamond location',
      features: {
        candidate_type: 'resource_location',
        explicit_memory_request: false,
        player_named_location: false,
        task_relevance: true,
        contains_resource: true,
        contains_chest: false,
        novelty: 'high',
        similar_record_exists: false,
      },
      policy_action: 'ask_confirmation',
      status: 'pending',
    };

    const res = validator.validateCandidate(candidate, 'M0');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /in M0 mode/);
  });

  // Malformed candidate ids not starting with the cand_ prefix must be rejected.
  it('rejects an invalid candidate_id prefix', () => {
    const candidate = {
      schema_version: '1.0' as const,
      candidate_id: 'invalid_id' as any,
      created_from_event_ids: ['evt_1' as const],
      candidate_type: 'named_place',
      summary: 'Camp',
      features: {} as any,
      policy_action: 'ask_confirmation' as const,
      status: 'pending' as const,
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /candidate_id/);
  });

  // A candidate must have at least one supporting event id (evidence_id).
  it('rejects when the evidence id (evidence_id) is missing', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_2',
      created_from_event_ids: [],
      candidate_type: 'named_place',
      summary: 'Camp',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'pending',
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /evidence event ID/);
  });

  // A persistent record carrying a position without player approval (status !== approved) must be rejected.
  it('rejects a persistent position without player approval', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_3',
      created_from_event_ids: ['evt_1'],
      candidate_type: 'named_place',
      summary: 'Hidden Shelter',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'pending',
      proposed_entity: {
        type: 'place',
        name: 'Hidden Shelter',
        world_id: 'w1',
        dimension: 'overworld',
        position: { x: 100, y: 64, z: -50 },
      },
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /without player approval/);
  });

  // A candidate with both player approval and supporting evidence must be accepted.
  it('accepts a valid approved, evidence-backed candidate', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_4',
      created_from_event_ids: ['evt_1', 'evt_2'],
      candidate_type: 'resource_location',
      summary: 'Iron Mine',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'approved',
      proposed_entity: {
        type: 'resource',
        name: 'Iron Mine',
        world_id: 'w1',
        dimension: 'overworld',
        position: { x: 100, y: 64, z: -50 },
      },
    };

    const res = validator.validateCandidate(candidate, 'M2');
    assert.equal(res.valid, true);
  });
});
