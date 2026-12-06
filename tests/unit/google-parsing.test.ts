/**
 * google-parsing.test.ts - Structured JSON parsing tests for Google AI Client.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import { createGoogleAiClient } from '../../src/llm/google-client.js';

describe('Google AI Client JSON Parsing', () => {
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
    google_ai: {
      api_key: 'test_key',
      base_url: 'https://generativelanguage.googleapis.com/v1beta',
      chat_model: 'gemini-2.5-flash',
      embedding_model: 'gemini-embedding-2',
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

  it('should parse structured JSON response from Gemini API into action, evidence_ids and memory_decision', async () => {
    const originalFetch = globalThis.fetch;
    const structuredModelOutput = {
      reply: 'Going to the oak tree.',
      evidence_ids: ['evt_test_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_oak_1' },
      memory_decision: {
        candidate_id: 'cand_123',
        decision: 'ask_confirmation',
        requires_confirmation: true,
        reason: 'New resource location',
      },
    };

    // Google Gemini API format: candidates[0].content.parts[0].text
    globalThis.fetch = async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify(structuredModelOutput),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const client = createGoogleAiClient(dummyConfig);
      const res = await client.chat('Let us go');

      assert.equal(res.action, 'go_to', 'Action should be parsed as go_to');
      assert.deepEqual(res.evidence_ids, ['evt_test_1'], 'Evidence IDs should be preserved');
      assert.equal(res.reply, 'Going to the oak tree.', 'Reply text should be extracted');
      assert.equal(res.action_args.target_entity_id, 'ent_oak_1');
      assert.equal(res.memory_decision.decision, 'ask_confirmation');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('should handle markdown fenced JSON blocks from Gemini: ```json ... ```', async () => {
    const originalFetch = globalThis.fetch;
    const structuredModelOutput = {
      reply: 'Understood, collecting wood.',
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
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n' + JSON.stringify(structuredModelOutput) + '\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const client = createGoogleAiClient(dummyConfig);
      const res = await client.chat('3 odun topla');

      assert.equal(res.action, 'collect_oak');
      assert.equal(res.action_args.count, 3);
      assert.equal(res.reply, 'Understood, collecting wood.');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
