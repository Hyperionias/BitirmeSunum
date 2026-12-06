/**
 * prompts.test.ts
 *
 * Verifies that skill prompt templates describe entity-id based arguments
 * compatible with response-schema.ts.
 * Covered module: src/llm/prompts.js.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildSkillArgumentGuide, getSkillPromptTemplate } from '../../src/llm/prompts.js';
import { agentResponseSchema } from '../../src/llm/response-schema.js';

// Response skeleton used in the tests.
function response(action: string, action_args: Record<string, unknown>) {
  return {
    reply: 'Ok.',
    evidence_ids: [],
    action,
    action_args,
    memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'none' },
  } as any;
}

describe('LLM Skill Prompt Templates', () => {
  // Templates must not describe raw coordinates or undefined tool names.
  it('should not describe raw coordinates or undefined tools', () => {
    for (const name of ['follow_player', 'go_to', 'collect_oak', 'deposit'] as const) {
      const { systemPrompt } = getSkillPromptTemplate(name);
      assert.doesNotMatch(systemPrompt, /target_position|chest_position|move_to_position|open_chest_session/);
    }
  });

  // Arguments described in templates must pass the schema.
  it('should describe arguments accepted by the response schema', () => {
    const samples = [
      response('follow_player', {}),
      response('go_to', { target_entity_id: 'ent_home' }),
      response('collect_oak', { count: 3 }),
      response('deposit', { chest_entity_id: 'ent_chest' }),
    ];
    for (const sample of samples) {
      assert.equal(agentResponseSchema.safeParse(sample).success, true, sample.action);
    }
  });

  it('should build user prompts from entity IDs', () => {
    assert.equal(
      getSkillPromptTemplate('go_to').userPrompt({} as any, response('go_to', { target_entity_id: 'ent_home' })),
      'Navigate to approved entity ent_home.',
    );
    assert.equal(
      getSkillPromptTemplate('deposit').userPrompt({} as any, response('deposit', { chest_entity_id: 'ent_c1' })),
      'Deposit collected logs into approved chest ent_c1.',
    );
    assert.equal(
      getSkillPromptTemplate('collect_oak').userPrompt({} as any, response('collect_oak', { count: 10 })),
      'Collect 10 visible oak log(s).',
    );
  });

  it('should include every skill in the argument guide', () => {
    const guide = buildSkillArgumentGuide();
    for (const key of ['follow_player', 'go_to', 'collect_oak', 'deposit', 'target_entity_id', 'chest_entity_id']) {
      assert.match(guide, new RegExp(key));
    }
  });

  it('should throw error for unsupported skill name', () => {
    assert.throws(() => getSkillPromptTemplate('stop' as any), /Unsupported skill name/);
  });
});
