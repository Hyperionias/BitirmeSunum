/**
 * ollama-client.ts - Backward-compatibility alias (Deprecated).
 *
 * Local Ollama has been removed entirely; all language model and embedding calls
 * go through the Google Gemini API (gemini-3.5-flash-lite and gemini-embedding-2).
 * New code must import google-client.ts directly.
 */

export {
  createGoogleAiClient,
  createGoogleAiClient as createOllamaClient,
  type GoogleAiClient,
  type GoogleAiClient as OllamaClient,
  parseChatResponse,
  parseEmbeddingResponse,
} from './google-client.js';
