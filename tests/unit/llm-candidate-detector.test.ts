import assert from 'node:assert/strict';
import test from 'node:test';
import { detectMemoryCandidateWithLlm } from '../../src/conversation/llm-candidate-detector.js';

const ctx = { eventId: 'evt_1' as const, position: { x: 10, y: 64, z: -5 }, worldId: 'w', dimension: 'overworld', existingEntityNames: ['old mine'] };

test('LLM candidate: statement becomes a pending candidate with model features', async () => {
  const c = await detectMemoryCandidateWithLlm('this place where i am standing is your house', ctx, async () => ({
    is_candidate: true, candidate_type: 'named_place', name: 'your house', explicit_memory_request: false,
    player_named_location: true, task_relevance: true, contains_resource: false, contains_chest: false,
  }));
  assert.ok(c);
  assert.equal(c.policy_action, 'ask_confirmation');
  assert.equal(c.proposed_entity?.name, 'your house');
  assert.deepEqual(c.position, { x: 10, y: 64, z: -5 });
  assert.equal(c.features.player_named_location, true);
  assert.equal(c.features.novelty, 'high');
});

test('LLM candidate: direct approval still requires an explicit phrase', async () => {
  const llm = async () => ({ is_candidate: true, candidate_type: 'named_place', name: 'base', explicit_memory_request: true,
    player_named_location: true, task_relevance: true, contains_resource: false, contains_chest: false });
  assert.equal((await detectMemoryCandidateWithLlm('please keep our base in mind', ctx, llm))?.policy_action, 'ask_confirmation');
  assert.equal((await detectMemoryCandidateWithLlm('remember this is our base', ctx, llm))?.policy_action, 'direct_approve');
});

test('LLM candidate: null when not a candidate, undefined on failure or bad output', async () => {
  assert.equal(await detectMemoryCandidateWithLlm('go to your house', ctx, async () => ({ is_candidate: false })), null);
  assert.equal(await detectMemoryCandidateWithLlm('x', ctx, async () => { throw new Error('down'); }), undefined);
  assert.equal(await detectMemoryCandidateWithLlm('x', ctx, async () => ({ foo: 1 })), undefined);
  assert.equal(await detectMemoryCandidateWithLlm('x', ctx, async () => ({ is_candidate: true, candidate_type: 'bogus' })), undefined);
});
