/**
 * validation.test.ts - Hafiza adayi dogrulama mantigi birim testleri.
 *
 * Bu dosya src/memory/validation.ts modulunun CandidateValidator sinifini test eder:
 *   - M0 kipinde kalici adaylarin reddedilmesi (M0 yalnizca son iletileri kullanir).
 *   - Gecersiz candidate_id on eki (cand_ disindakiler) tasiyanlarin reddi.
 *   - Dayanak olay kimligi (evidence_ids) eksik olan adaylarin reddi.
 *   - Oyuncu onayi olmadan kalici konum yazilmasinin engellenmesi.
 *   - Onayli ve dayanak kanitli gecerli adaylarin kabul edilmesi.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import type { MemoryCandidate } from '../../src/domain/types.js';
import { CandidateValidator } from '../../src/memory/validation.js';

describe('CandidateValidator Tests', () => {
  // Testler icin ornek yapilandirma nesnesi.
  const mockConfig: AppConfig = {
    schema_version: '1.0',
    minecraft: { host: 'localhost', port: 25565, bot_username: 'bot', player_username: null, version: null, auth: 'offline' },
    ollama: { base_url: 'http://ollama.local:11434', chat_model: null, embedding_model: null, request_timeout_ms: 10000 },
    observation: { max_distance_blocks: 16, require_line_of_sight: true },
    skills: { timeout_ms: 30000, max_replans: 2 },
    memory_mode: 'M1',
    pretest_settings_frozen: false,
  };

  const validator = new CandidateValidator(mockConfig);

  // M0 modunda kalici hafiza kullanilmadigi icin her turlu kalici aday reddedilmelidir.
  it('M0 kipinde kalıcı adayları reddeder', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_1',
      created_from_event_ids: ['evt_1'],
      candidate_type: 'resource_location',
      summary: 'Elmas konumu',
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
    assert.match(res.reason ?? '', /M0 kipinde/);
  });

  // cand_ on eki ile baslamayan hatali aday kimlikleri reddedilmelidir.
  it('geçersiz candidate_id önekini reddeder', () => {
    const candidate = {
      schema_version: '1.0' as const,
      candidate_id: 'invalid_id' as any,
      created_from_event_ids: ['evt_1' as const],
      candidate_type: 'named_place',
      summary: 'Kamp',
      features: {} as any,
      policy_action: 'ask_confirmation' as const,
      status: 'pending' as const,
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /candidate_id/);
  });

  // Adayin dayandigi en az bir olay kimligi (evidence_id) bulunmak zorundadir.
  it('dayanak kimliği (evidence_id) eksikse reddeder', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_2',
      created_from_event_ids: [],
      candidate_type: 'named_place',
      summary: 'Kamp',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'pending',
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /dayanak olay kimliği/);
  });

  // Oyuncu onayi alinmadan (status !== approved) konum tasiyan kalici kayit reddedilmelidir.
  it('oyuncu onayı olmadan kalıcı konumu reddeder', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_3',
      created_from_event_ids: ['evt_1'],
      candidate_type: 'named_place',
      summary: 'Gizli Sığınak',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'pending',
      proposed_entity: {
        type: 'place',
        name: 'Gizli Sığınak',
        world_id: 'w1',
        dimension: 'overworld',
        position: { x: 100, y: 64, z: -50 },
      },
    };

    const res = validator.validateCandidate(candidate, 'M1');
    assert.equal(res.valid, false);
    assert.match(res.reason ?? '', /Oyuncu onayı olmadan kalıcı konum/);
  });

  // Hem oyuncu onayi hem dayanak olay kanitlari eksiksiz olan aday onaylanmalidir.
  it('onaylı ve kanıtlı geçerli adayı kabul eder', () => {
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: 'cand_test_4',
      created_from_event_ids: ['evt_1', 'evt_2'],
      candidate_type: 'resource_location',
      summary: 'Demir Madeni',
      features: {} as any,
      policy_action: 'ask_confirmation',
      status: 'approved',
      proposed_entity: {
        type: 'resource',
        name: 'Demir Madeni',
        world_id: 'w1',
        dimension: 'overworld',
        position: { x: 100, y: 64, z: -50 },
      },
    };

    const res = validator.validateCandidate(candidate, 'M2');
    assert.equal(res.valid, true);
  });
});
