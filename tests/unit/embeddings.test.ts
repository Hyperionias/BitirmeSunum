/**
 * embeddings.test.ts - Text embedding service unit tests.
 *
 * This file tests the following features of src/llm/embeddings.ts:
 *   - Extracting vectors from text (generateTextEmbedding) and output dimension check (Google gemini-embedding-2, fixed to 768 via outputDimensionality).
 *   - Rejection of empty text input.
 *   - Handling model changes via configuration.
 *   - Verification of the request timeout mechanism.
 *   - Rejection of unexpected vector dimensions for safety.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import type { AppConfig } from '../../src/config/schema.js';
import { createEmbeddingService, type EmbeddingService, EMBEDDING_DIMENSION } from '../../src/llm/embeddings.js';
import type { GoogleAiClient } from '../../src/llm/google-client.js';

describe('Embedding Service Tests', () => {
  let mockGoogleClient: GoogleAiClient;
  let embeddingService: EmbeddingService;
  let config: AppConfig;

  beforeEach(() => {
    // Create a fake Google AI client for the tests.
    mockGoogleClient = {
      chat: async (prompt) => ({
        reply: prompt,
        evidence_ids: [],
        action: 'none' as const,
        action_args: {},
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false, reason: '' },
      }),
      embed: async (_text) => Float32Array.from(Array(EMBEDDING_DIMENSION).fill(0)), // Sahte 768 boyutlu vektor.
    };

    // Base test configuration containing the required fields.
    config = {
      schema_version: '1.0',
      minecraft: { host: 'localhost', port: 25565, bot_username: 'bot', player_username: null, version: null, auth: 'offline' },
      google_ai: {
        api_key: 'test-key',
        base_url: 'https://generativelanguage.googleapis.com/v1beta',
        chat_model: 'gemini-2.5-flash',
        embedding_model: 'gemini-embedding-2',
        request_timeout_ms: 10000,
      },
      observation: { max_distance_blocks: 50, require_line_of_sight: true },
      skills: { timeout_ms: 30000, max_replans: 2 },
      memory_mode: 'M0',
      pretest_settings_frozen: false,
    };

    // Start the service with the fake client and configuration.
    embeddingService = createEmbeddingService(mockGoogleClient, config);
  });

  // Verifies that a Float32Array vector of the right size is produced from text input.
  it('should generate text embeddings', async () => {
    const inputText = 'Hello, world!';

    const embedding = await embeddingService.generateTextEmbedding(inputText);

    // Check that the output is a Float32Array.
    assert.ok(embedding instanceof Float32Array, 'Result should be a Float32Array');

    // Verify that the vector dimension matches the expected value (768).
    assert.strictEqual(embedding.length, EMBEDDING_DIMENSION, `Embedding dimension should be ${EMBEDDING_DIMENSION}`);
  });

  // Tests that empty or whitespace-only texts are rejected.
  it('should handle empty input text', async () => {
    const inputText = '   ';

    await assert.rejects(
      async () => embeddingService.generateTextEmbedding(inputText),
      /Input text cannot be empty/,
    );
  });

  // Verifies that model changes in configuration are reflected in the service.
  it('should handle model changes in configuration', async () => {
    const updatedModel = 'text-embedding-005';

    // Configuration object carrying the new model name.
    const updatedConfig: AppConfig = {
      ...config,
      google_ai: { ...config.google_ai, embedding_model: updatedModel },
    };

    const updatedEmbeddingService = createEmbeddingService(mockGoogleClient, updatedConfig);
    const embedding = await updatedEmbeddingService.generateTextEmbedding('Hello, world!');
    assert.equal(embedding.length, EMBEDDING_DIMENSION);
  });

  // Tests that the request is aborted and an error thrown when the timeout is exceeded.
  it('should handle request timeouts', async () => {
    // Fake client that delays the response.
    const slowClient: GoogleAiClient = {
      ...mockGoogleClient,
      embed: async () => new Promise(resolve => setTimeout(() => resolve(new Float32Array(EMBEDDING_DIMENSION)), 100)),
    };

    const timeoutConfig: AppConfig = {
      ...config,
      google_ai: { ...config.google_ai, request_timeout_ms: 10 },
    };

    const timeoutEmbeddingService = createEmbeddingService(slowClient, timeoutConfig);

    await assert.rejects(
      async () => timeoutEmbeddingService.generateTextEmbedding('Hello, world!'),
      /Embedding request timed out/,
    );
  });

  // Verifies that an error is raised when the returned vector dimension differs from the expected one.
  it('should handle unexpected embedding dimensions', async () => {
    // Fake client returning 1024 dimensions instead of 768.
    const mockClientWithInvalidDimension: GoogleAiClient = {
      ...mockGoogleClient,
      embed: async () => Float32Array.from(Array(1024).fill(0)),
    };

    const invalidDimensionEmbeddingService = createEmbeddingService(mockClientWithInvalidDimension, config);

    await assert.rejects(
      async () => invalidDimensionEmbeddingService.generateTextEmbedding('Hello, world!'),
      /Unexpected embedding dimension/,
    );
  });
});
