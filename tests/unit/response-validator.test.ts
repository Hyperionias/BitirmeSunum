/**
 * response-validator.test.ts - Model yaniti dogrulama birim testleri.
 *
 * Bu dosya src/llm/response-validator.ts modulunu test eder:
 *   - validateAgentResponse fonksiyonunun model yanitindaki tum alanlari denetlemesi,
 *   - reply, evidence_ids, action, action_args, memory_decision alanlarinin varligi,
 *   - Gorus hatti gereksinimi (require_line_of_sight) durumunda dayanak kontrolu,
 *   - Izinli eylemler ve eylemlere ozgu zorunlu parametrelerin (target_entity_id, count, chest_entity_id) dogrulanmasi.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AppConfig } from '../../src/config/schema.js';
import { validateAgentResponse } from '../../src/llm/response-validator.js';

describe('validateAgentResponse', () => {
  // Testler icin temel yapilandirma nesnesi.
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
    ollama: {
      base_url: 'http://ollama:11437/api/chat/completions',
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

  // Tum alanlari eksiksiz ve semaya uygun yanitin gecerli kabul edildigini dogrular.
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

  // reply alani eksik oldugunda dogrulamanin basarisiz oldugunu test eder.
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

  // evidence_ids alani eksik oldugunda dogrulamanin basarisiz oldugunu test eder.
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

  // action alani eksik oldugunda hatanin tespit edildigini test eder.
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

  // action_args alani eksik oldugunda hatanin tespit edildigini test eder.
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

  // memory_decision alani eksik oldugunda hatanin tespit edildigini test eder.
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

  // memory_decision icinde candidate_id eksik oldugunda dogrulamanin reddettigini dogrular.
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

  // memory_decision icinde decision alani eksik oldugunda reddedildigini test eder.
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

  // memory_decision icinde requires_confirmation eksik oldugunda reddedildigini dogrular.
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

  // memory_decision icinde reason gerekce metni eksik oldugunda reddedildigini test eder.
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

  // Gorus hatti zorunlu iken bos evidence_ids dizisinin reddedildigini test eder.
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
    assert.ok(result.errors.some(err => err.includes('Eksik dayanaklar')));
  });

  // Gorus hatti zorunlu degilken bos evidence_ids dizisinin kabul edildigini dogrular.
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

  // Izinli bes beceri disinda gecersiz bir eylem adi geldiginde reddedildigini dogrular.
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

  // go_to eyleminde target_entity_id parametresi eksik oldugunda reddedildigini test eder.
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

  // collect_oak eyleminde count negatif veya gecersiz oldugunda reddedildigini test eder.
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

  // deposit eyleminde chest_entity_id eksik oldugunda reddedildigini test eder.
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
});
