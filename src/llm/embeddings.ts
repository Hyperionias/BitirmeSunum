/**
 * Text embedding service.
 *
 * This module produces a fixed-size (768) embedding vector for text via the
 * Google Gemini Embedding API (gemini-embedding-2).
 * Input: raw text. Output: numeric vector as a Float32Array.
 * Role in the project: converts text to vectors so memory records and queries can be
 * compared by vector similarity (the basis of the M1 and M2 memory methods).
 */
import type { AppConfig } from '../config/schema.js';
import type { GoogleAiClient } from './google-client.js';

// External interface of a service that produces text embedding vectors.
export interface EmbeddingService {
  // Converts the given text to an embedding vector; returns a Float32Array.
  generateTextEmbedding: (text: string) => Promise<Float32Array>;
}

// Google gemini-embedding-2 vector size (fixed to 768 via outputDimensionality).
export const EMBEDDING_DIMENSION = 768;

// Builds a concrete embedding service from the Google AI client and app config.
export function createEmbeddingService(
  client: GoogleAiClient,
  config: AppConfig,
): EmbeddingService {
  const requestTimeoutMs = config.google_ai.request_timeout_ms;
  let lastModel = '';

  return {
    generateTextEmbedding: async (text: string) => {
      // Empty or whitespace-only text is rejected.
      if (!text.trim()) {
        throw new Error('Input text cannot be empty or only whitespace');
      }

      // Model check
      const model = config.google_ai.embedding_model ?? 'gemini-embedding-2';
      if (model !== lastModel) {
        if (lastModel) {
          console.warn(`Embedding model changed from "${lastModel}" to "${model}". This may cause inconsistencies.`);
        }
        lastModel = model;
      }

      // Set up a timeout to catch long-running requests.
      let timeoutId: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('Embedding request timed out'));
        }, requestTimeoutMs);
      });

      try {
        // Race the embedding request against the timeout promise.
        const embedding = await Promise.race([
          client.embed(text),
          timeoutPromise,
        ]);

        // Reject vectors whose size differs from the expected one.
        if (embedding.length !== EMBEDDING_DIMENSION) {
          throw new Error(`Unexpected embedding dimension: expected ${EMBEDDING_DIMENSION}, got ${embedding.length}`);
        }
        return embedding;
      } catch (error: unknown) {
        if (error instanceof Error && error.message === 'Embedding request timed out') {
          throw error;
        }
        throw new Error(`Failed to generate text embedding: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    },
  };
}
