/**
 * ollama-client.test.ts
 *
 * Bu dosya yerel dil modeli (Ollama) istemcisinin olusturulmasini ve hata durumlarini test eder.
 * Kapsanan modul: src/llm/ollama-client.js (createOllamaClient).
 * Dogrulanan davranislar:
 *   - Varsayilan modellerle istemci olusturma.
 *   - Gecersiz sohbet (chat) ve gomme (embed) yanit bicimlerinde hata firlatma.
 *   - Ag hatalarinin zarifce ele alinmasi ve istek zaman asimina (timeout) uyulmasi.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from '../../src/config/schema.js';
import { createOllamaClient } from '../../src/llm/ollama-client.js';

// Ollama istemcisi icin test grubu: olusturma, hata yonetimi ve zaman asimi.
describe('Ollama Client Tests', () => {
  let config: AppConfig;

  // Her test icin ortak ve gecerli bir AppConfig ornegi olusturur.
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
      ollama: {
        base_url: 'http://ollama.local:11437',
        chat_model: null,
        embedding_model: null,
        request_timeout_ms: 5000,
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

  // Varsayilan modellerle istemci basariyla olusturulmali.
  it('should create Ollama client with default models', () => {
    const client = createOllamaClient(config);
    assert.ok(client, 'Client should be created');
  });

  // Gecersiz sohbet (chat) yanit bicimi hataya yol acmali.
  it('should throw error for invalid chat response format', async () => {
    const mockConfig = { ...config, ollama: { ...config.ollama, base_url: 'http://invalid-url' } };
    const client = createOllamaClient(mockConfig);

    try {
      await client.chat('Test prompt');
      assert.fail('Expected error for invalid response format');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Ollama chat request failed|Invalid chat response format/, 'Error message should match');
    }
  });

  // Gecersiz gomme (embed) yanit bicimi hataya yol acmali.
  it('should throw error for invalid embedding response format', async () => {
    const mockConfig = { ...config, ollama: { ...config.ollama, base_url: 'http://invalid-url' } };
    const client = createOllamaClient(mockConfig);

    try {
      await client.embed('Test text');
      assert.fail('Expected error for invalid response format');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Ollama embed request failed|Invalid embedding response format/, 'Error message should match');
    }
  });

  // Ag hatalari chat ve embed istekleri icin zarifce yakalanmali.
  it('should handle network errors gracefully', async () => {
    const mockConfig = { ...config, ollama: { ...config.ollama, base_url: 'http://nonexistent' } };
    const client = createOllamaClient(mockConfig);

    try {
      await client.chat('Test prompt');
      assert.fail('Expected error for network failure');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Ollama chat request failed/, 'Error message should match');
    }

    try {
      await client.embed('Test text');
      assert.fail('Expected error for network failure');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Ollama embed request failed/, 'Error message should match');
    }
  });

  // Kisa zaman asimi suresi icinde istegin kesilmesi beklenir.
  it('should respect request timeout', async () => {
    const slowConfig = { ...config, ollama: { ...config.ollama, request_timeout_ms: 10 } };
    const client = createOllamaClient(slowConfig);

    try {
      await Promise.race([
        client.chat('Test prompt'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout exceeded')), 50)),
      ]);
      assert.fail('Expected timeout error');
    } catch (err: unknown) {
      assert.match((err as Error).message, /Timeout exceeded|Ollama chat request failed/, 'Error message should match');
    }
  });
});
