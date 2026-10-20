/**
 * embeddings.test.ts - Metin gomme (embedding) servisi birim testleri.
 *
 * Bu dosya src/llm/embeddings.ts modulunun asagidaki ozelliklerini test eder:
 *   - Metinlerden vektor cikarma (generateTextEmbedding) ve cikti boyutu kontrolu.
 *   - Bos metin girdilerinin reddedilmesi.
 *   - Yapilandirma uzerinden model degisikliklerinin yonetimi.
 *   - Istek zaman asimi (timeout) mekanizmasinin dogrulanmasi.
 *   - Beklenmeyen vektor boyutlarinin guvenlik gerekcesiyle reddedilmesi.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Yalnizca tip tanimlarini ice aktarir.
import type { AppConfig } from '../../src/config/schema.js';
import { createEmbeddingService, type EmbeddingService } from '../../src/llm/embeddings.js';
import type { OllamaClient } from '../../src/llm/ollama-client.js';

describe('Embedding Service Tests', () => {
  let mockOllamaClient: OllamaClient;
  let embeddingService: EmbeddingService;
  let config: AppConfig;

  beforeEach(() => {
    // Testler icin sahte Ollama istemcisi olustur.
    mockOllamaClient = {
      chat: async (prompt) => ({
        reply: prompt,
        evidence_ids: [],
        action: 'none' as const,
        action_args: {},
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false, reason: '' },
      }),
      embed: async (_text) => Float32Array.from(Array(4096).fill(0)), // Sahte 4096 boyutlu vektor.
    };

    // Zorunlu alanlari iceren temel test yapilandirmasi.
    config = {
      schema_version: '1.0',
      minecraft: { host: 'localhost', port: 25565, bot_username: 'bot', player_username: null, version: null, auth: 'offline' },
      ollama: { base_url: 'http://ollama.local:11434', chat_model: null, embedding_model: null, request_timeout_ms: 10000 },
      observation: { max_distance_blocks: 50, require_line_of_sight: true },
      skills: { timeout_ms: 30000, max_replans: 2 },
      memory_mode: 'M0',
      pretest_settings_frozen: false,
    };

    // Sahte istemci ve yapilandirma ile servisi baslat.
    embeddingService = createEmbeddingService(mockOllamaClient, config);
  });

  // Metin girdisinden dogru boyutta Float32Array vektoru uretildigini dogrular.
  it('should generate text embeddings', async () => {
    const inputText = 'Hello, world!';
    const expectedDimension = 4096;

    const embedding = await embeddingService.generateTextEmbedding(inputText);

    // Ciktinin Float32Array turunde oldugunu kontrol et.
    assert.ok(embedding instanceof Float32Array, 'Result should be a Float32Array');

    // Vektor boyutunun beklenen degerle eslestigini dogrula.
    assert.strictEqual(embedding.length, expectedDimension, `Embedding dimension should be ${expectedDimension}`);
  });

  // Bos veya yalnizca bosluk iceren metinlerin reddedildigini test eder.
  it('should handle empty input text', async () => {
    const inputText = '   ';

    await assert.rejects(
      async () => embeddingService.generateTextEmbedding(inputText),
      /Input text cannot be empty/,
    );
  });

  // Yapilandirmadaki model degisikliklerinin servise yansitildigini dogrular.
  it('should handle model changes in configuration', async () => {
    const updatedModel = 'llama3.2-16b:fast';

    // Yeni model adini tasiyan yapilandirma nesnesi.
    const updatedConfig: AppConfig = {
      ...config,
      ollama: { ...config.ollama, embedding_model: updatedModel },
    };

    const updatedEmbeddingService = createEmbeddingService(mockOllamaClient, updatedConfig);
    const embedding = await updatedEmbeddingService.generateTextEmbedding('Hello, world!');
    assert.equal(embedding.length, 4096);
  });

  // Zaman asimi suresi asildiginda istegin iptal edilip hata firlatildigini test eder.
  it('should handle request timeouts', async () => {
    // Yaniti geciktiren sahte istemci ornegi.
    const slowClient: OllamaClient = {
      ...mockOllamaClient,
      embed: async () => new Promise(resolve => setTimeout(() => resolve(new Float32Array(4096)), 100)),
    };

    const timeoutConfig: AppConfig = {
      ...config,
      ollama: { ...config.ollama, request_timeout_ms: 10 },
    };

    const timeoutEmbeddingService = createEmbeddingService(slowClient, timeoutConfig);

    await assert.rejects(
      async () => timeoutEmbeddingService.generateTextEmbedding('Hello, world!'),
      /Embedding request timed out/,
    );
  });

  // Modelden donen vektor boyutunun beklenenden farkli olmasi durumunda hata verildigini dogrular.
  it('should handle unexpected embedding dimensions', async () => {
    // 4096 yerine 1024 boyut donen sahte istemci.
    const mockOllamaClientWithInvalidDimension: OllamaClient = {
      ...mockOllamaClient,
      embed: async () => Float32Array.from(Array(1024).fill(0)),
    };

    const invalidDimensionEmbeddingService = createEmbeddingService(mockOllamaClientWithInvalidDimension, config);

    await assert.rejects(
      async () => invalidDimensionEmbeddingService.generateTextEmbedding('Hello, world!'),
      /Unexpected embedding dimension/,
    );
  });
});
