/**
 * ollama-parsing.test.ts - Phase 1 & 2: Reproduce bug in chat response parsing.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import { createOllamaClient } from '../../src/llm/ollama-client.js';

describe('Bug Reproduction: Ollama Client JSON Parsing', () => {
  const dummyConfig: AppConfig = {
    schema_version: '1.0',
    minecraft: {
      host: 'localhost',
      port: 25565,
      bot_username: 'bot_test',
      player_username: null,
      version: null,
      auth: 'offline',
    },
    ollama: {
      base_url: 'http://localhost:11434',
      chat_model: null,
      embedding_model: null,
      request_timeout_ms: 1000,
    },
    observation: {
      max_distance_blocks: 20,
      require_line_of_sight: true,
    },
    skills: {
      timeout_ms: 60000,
      max_replans: 3,
    },
    memory_mode: 'M1',
    pretest_settings_frozen: false,
  };

  it('should parse structured JSON response from LLM into action, evidence_ids and memory_decision', async () => {
    // Mock global fetch to return structured JSON in content
    const originalFetch = globalThis.fetch;
    const structuredModelOutput = {
      reply: 'Meşe ağacına gidiyorum.',
      evidence_ids: ['evt_test_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_oak_1' },
      memory_decision: {
        candidate_id: 'cand_123',
        decision: 'ask_confirmation',
        requires_confirmation: true,
        reason: 'Yeni kaynak konumu',
      },
    };

    globalThis.fetch = async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(structuredModelOutput),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const client = createOllamaClient(dummyConfig);
      const res = await client.chat('Gidelim');

      // Assert that structured JSON is parsed, not kept as raw string with action: "none"
      assert.equal(res.action, 'go_to', 'Action should be parsed as go_to');
      assert.deepEqual(res.evidence_ids, ['evt_test_1'], 'Evidence IDs should be preserved');
      assert.equal(res.reply, 'Meşe ağacına gidiyorum.', 'Reply text should be extracted');
      assert.equal(res.action_args.target_entity_id, 'ent_oak_1');
      assert.equal(res.memory_decision.decision, 'ask_confirmation');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('should handle markdown fenced JSON blocks: ```json ... ```', async () => {
    const originalFetch = globalThis.fetch;
    const structuredModelOutput = {
      reply: 'Anlaşıldı, odun topluyorum.',
      evidence_ids: ['evt_test_2'],
      action: 'collect_oak',
      action_args: { count: 3 },
      memory_decision: {
        candidate_id: null,
        decision: 'none',
        requires_confirmation: false,
        reason: 'none',
      },
    };

    globalThis.fetch = async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '```json\n' + JSON.stringify(structuredModelOutput) + '\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const client = createOllamaClient(dummyConfig);
      const res = await client.chat('3 odun topla');

      assert.equal(res.action, 'collect_oak');
      assert.equal(res.action_args.count, 3);
      assert.equal(res.reply, 'Anlaşıldı, odun topluyorum.');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
