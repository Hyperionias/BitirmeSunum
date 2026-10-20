/**
 * response-schema.test.ts
 *
 * Bu dosya ajan yaniti icin JSON sema (schema) dogrulamasini test eder.
 * Kapsanan modul: src/llm/response-schema.js (agentResponseSchema).
 * Izin disi eylemlerin, fazladan alanlarin ve eksik onay bilgilerinin reddedildigini dogrular.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentResponseSchema } from '../../src/llm/response-schema.js';

// Sema dogrulamasi icin ortak, gecerli bir ajan yaniti ornegi.
const response = {
  reply: 'Bu konumu bilmiyorum.', evidence_ids: [], action: 'none', action_args: {},
  memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Dayanak yok.' },
};

// Izin disi eylem ve ek alanlar sema tarafindan reddedilir.
test('İzin dışı eylemler ve ek alanlar reddedilir', () => {
  assert.equal(agentResponseSchema.safeParse(response).success, true);
  assert.equal(agentResponseSchema.safeParse({ ...response, action: 'run_shell' }).success, false);
  assert.equal(agentResponseSchema.safeParse({ ...response, code: 'process.exit()' }).success, false);
  assert.equal(agentResponseSchema.safeParse({ ...response, action: 'go_to', action_args: { x: 1, y: 2, z: 3 } }).success, false);
});

// Onay sorusunda aday kimligi ve onay bayragi zorunludur; eksikse reddedilir.
test('Onay sorusunun aday kimliği ve onay bayrağı zorunludur', () => {
  assert.equal(agentResponseSchema.safeParse({ ...response, memory_decision: {
    candidate_id: 'cand_fixture', decision: 'ask_confirmation', requires_confirmation: false, reason: 'Önemli yer.',
  } }).success, false);
});
