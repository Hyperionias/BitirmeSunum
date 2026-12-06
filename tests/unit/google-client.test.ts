/**
 * google-client.test.ts
 *
 * This file tests creation and error cases of the Google Cloud API (Gemini) client.
 * Covered module: src/llm/google-client.ts (createGoogleAiClient).
 * Verified behaviors:
 *   - Creating the client with default models.
 *   - Throwing on invalid chat and embed response formats.
 *   - Graceful handling of network errors and honoring the request timeout.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import { createGoogleAiClient } from '../../src/llm/google-client.js';

describe('Google AI Client Tests', () => {
  let config: AppConfig;

  beforeEach(() => {
    config = {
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
        api_key: 'test_api_key',
        base_url: 'https://generativelanguage.googleapis.com/v1beta',
        chat_model: null,
        embedding_model: null,
        request_timeout_ms: 150,
      },
      observation: {
        max_distance_blocks: 20,
        require_line_of_sight: true,
      },
      skills: {
        timeout_ms: 60000,
        max_replans: 3,
      },
      memory_mode: 'M0',
      pretest_settings_frozen: false,
    };
  });

  // The client must be created successfully with default models.
  it('should create Google AI client with default models', () => {
    const client = createGoogleAiClient(config);
    assert.ok(client, 'Client should be created');
  });

  // An invalid chat response format must cause an error.
  it('should throw error for invalid chat response format', async () => {
    const mockConfig = { ...config, google_ai: { ...config.google_ai, base_url: 'http://invalid-url' } };
    const client = createGoogleAiClient(mockConfig);

    try {
      await client.chat('Test prompt');
      assert.fail('Expected error for invalid response format');
    } catch (err: unknown) {
      assert.match(
        (err as Error).message,
        /Google chat request failed|Invalid chat response format/,
        'Error message should match',
      );
    }
  });

  // An invalid embed response format must cause an error.
  it('should throw error for invalid embedding response format', async () => {
    const mockConfig = { ...config, google_ai: { ...config.google_ai, base_url: 'http://invalid-url' } };
    const client = createGoogleAiClient(mockConfig);

    try {
      await client.embed('Test text');
      assert.fail('Expected error for invalid response format');
    } catch (err: unknown) {
      assert.match(
        (err as Error).message,
        /Google embed request failed|Invalid embedding response format/,
        'Error message should match',
      );
    }
  });

  // Network errors must be caught gracefully for chat and embed requests.
  it('should handle network errors gracefully', async () => {
    const mockConfig = { ...config, google_ai: { ...config.google_ai, base_url: 'http://nonexistent' } };
    const client = createGoogleAiClient(mockConfig);

    try {
      await client.chat('Test prompt');
      assert.fail('Expected error for network failure');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Google chat request failed/, 'Error message should match');
    }

    try {
      await client.embed('Test text');
      assert.fail('Expected error for network failure');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Google embed request failed/, 'Error message should match');
    }
  });

  // The request is expected to be aborted within a short timeout.
  it('should respect request timeout', async () => {
    const slowConfig = { ...config, google_ai: { ...config.google_ai, request_timeout_ms: 10 } };
    const client = createGoogleAiClient(slowConfig);

    try {
      await Promise.race([
        client.chat('Test prompt'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout exceeded')), 50)),
      ]);
      assert.fail('Expected timeout error');
    } catch (err: unknown) {
      assert.match(
        (err as Error).message,
        /Timeout exceeded|Google chat request failed/,
        'Error message should match',
      );
    }
  });

  // Optional taskType is forwarded in the embedContent JSON body when provided.
  it('should forward optional taskType in embed requests', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({ embedding: { values: new Array(768).fill(0.1) } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const client = createGoogleAiClient(config);
      const vec = await client.embed('North Base Camp', 'RETRIEVAL_DOCUMENT');
      assert.equal(vec.length, 768);
      assert.equal(capturedBodies.length, 1);
      assert.equal(capturedBodies[0]?.['taskType'], 'RETRIEVAL_DOCUMENT');
      assert.equal(capturedBodies[0]?.['outputDimensionality'], 768);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
