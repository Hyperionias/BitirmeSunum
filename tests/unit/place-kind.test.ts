import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanPlaceName, placeKindOf } from '../../src/memory/place-kind.js';
import { extractMemoryCandidate } from '../../src/conversation/candidate-extractor.js';
import { ForgetMemorySkill } from '../../src/skills/forget-memory.js';
import type { AgentResponse } from '../../src/llm/response-schema.js';

test('placeKindOf groups house/base/home and picks the first mention', () => {
  assert.equal(placeKindOf('our main base'), 'home');
  assert.equal(placeKindOf('your house and that orange bed is your bed'), 'home');
  assert.equal(placeKindOf('the wheat farm'), 'farm');
  assert.equal(placeKindOf('a big tree'), null);
});

test('cleanPlaceName strips command phrasing', () => {
  assert.equal(cleanPlaceName('remember this is our main base'), 'our main base');
  assert.equal(cleanPlaceName('this place where i am standing is your house and that orange bed is your bed'), 'your house');
  assert.equal(cleanPlaceName('here is the iron mine'), 'the iron mine');
});

test('a statement containing "where" is not treated as a question', () => {
  const c = extractMemoryCandidate('this place where i am standing is your house', {
    eventId: 'evt_x', position: { x: 1, y: 64, z: 1 }, worldId: 'w', dimension: 'overworld',
  });
  assert.ok(c);
  assert.equal(c.proposed_entity?.name, 'your house');
  assert.equal(extractMemoryCandidate('where is your house?'), null);
  assert.equal(extractMemoryCandidate('is this your house'), null);
});

test('ForgetMemorySkill calls the callback and verifies removal', async () => {
  const calls: string[] = [];
  const skill = new ForgetMemorySkill(async (t) => {
    calls.push(t);
    return t === 'all' ? ['our main base'] : [];
  });
  const mk = (target: string) => ({ reply: 'x', evidence_ids: [], action: 'forget_memory', action_args: { target },
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'r' } } as AgentResponse);
  const ctx = { signal: new AbortController().signal, timeout_ms: 1000, player_authorized: true };
  assert.equal((await skill.execute(mk('all'), ctx)).status, 'verified_success');
  assert.equal((await skill.execute(mk('ent_missing'), ctx)).status, 'failed');
  assert.equal((await skill.execute(mk('everything'), ctx)).status, 'failed');
  assert.equal((await new ForgetMemorySkill().execute(mk('all'), ctx)).status, 'failed');
  assert.deepEqual(calls, ['all', 'ent_missing']);
});
