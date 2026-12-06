/**
 * google-client.ts - Google Gemini API HTTP client.
 *
 * Runs chat (generateContent) and embedding (embedContent) requests via the
 * Google Generative Language API (v1beta).
 * Input: prompt or raw text.
 * Output: validated AgentResponse or Float32Array vector.
 */

import type { AppConfig } from '../config/schema.js';
import type { AgentResponse } from './response-schema.js';

// Supported Google Gemini embedding task types.
export type EmbedTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY' | 'SEMANTIC_SIMILARITY';

// Generic Google AI client interface for chat and embedding requests.
export interface GoogleAiClient {
  chat: (prompt: string, systemInstruction?: string) => Promise<AgentResponse>;
  embed: (text: string, taskType?: EmbedTaskType) => Promise<Float32Array>;
}

// Default Google models
export const DEFAULT_GOOGLE_CHAT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GOOGLE_EMBEDDING_MODEL = 'gemini-embedding-2';

// Builds a concrete Google AI client from app config.
export function createGoogleAiClient(config: AppConfig): GoogleAiClient {
  const apiKey = config.google_ai.api_key;
  const baseUrl = config.google_ai.base_url.replace(/\/$/, '');
  const chatModel = config.google_ai.chat_model ?? DEFAULT_GOOGLE_CHAT_MODEL;
  const embeddingModel = config.google_ai.embedding_model ?? DEFAULT_GOOGLE_EMBEDDING_MODEL;
  const timeoutMs = config.google_ai.request_timeout_ms;

  return {
    chat: async (prompt: string, systemInstruction?: string): Promise<AgentResponse> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        // The API key travels in the x-goog-api-key header, not in the URL.
        const endpoint = `${baseUrl}/models/${chatModel}:generateContent`;

        const requestBody: Record<string, unknown> = {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        };

        if (systemInstruction) {
          requestBody['systemInstruction'] = {
            parts: [{ text: systemInstruction }],
          };
        }

        response = await fetch(endpoint, {
          method: 'POST',
          headers: buildHeaders(apiKey),
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        throw new Error(
          `Google chat request failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => response.statusText);
        throw new Error(`Google chat request failed: HTTP ${response.status} - ${errorText}`);
      }

      const data = await response.json();
      return parseChatResponse(data);
    },

    embed: async (text: string, taskType?: EmbedTaskType): Promise<Float32Array> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        const endpoint = `${baseUrl}/models/${embeddingModel}:embedContent`;

        const modelResourceName = embeddingModel.startsWith('models/')
          ? embeddingModel
          : `models/${embeddingModel}`;

        response = await fetch(endpoint, {
          method: 'POST',
          headers: buildHeaders(apiKey),
          body: JSON.stringify({
            model: modelResourceName,
            content: { parts: [{ text }] },
            // gemini-embedding-2 returns 3072 dimensions by default; fixed to 768.
            outputDimensionality: 768,
            ...(taskType ? { taskType } : {}),
          }),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        throw new Error(
          `Google embed request failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => response.statusText);
        throw new Error(`Google embed request failed: HTTP ${response.status} - ${errorText}`);
      }

      const data = await response.json();
      return parseEmbeddingResponse(data);
    },
  };
}

// Builds request headers; adds the key to x-goog-api-key if present.
function buildHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['x-goog-api-key'] = apiKey;
  return headers;
}

// Safe reply shown to the player when JSON parsing fails.
export const SAFE_PARSE_FAILURE_REPLY = "I didn't quite understand the command, could you repeat it?";

// Validates the model response body with parseChatResponse.
export function parseChatResponse(data: unknown): AgentResponse {
  if (typeof data !== 'object' || !data) {
    throw new Error('Invalid chat response format');
  }

  const d = data as any;
  // Google Gemini API formati: candidates[0].content.parts[0].text
  // OpenAI / standart format fallback: choices[0].message.content
  let rawContent: string | undefined = undefined;

  if (Array.isArray(d.candidates) && d.candidates.length > 0) {
    const candidate = d.candidates[0];
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts) && parts.length > 0 && typeof parts[0]?.text === 'string') {
      rawContent = parts[0].text;
    }
  } else if (d.choices?.[0]?.message?.content) {
    rawContent = d.choices[0].message.content;
  } else if (typeof d.reply === 'string') {
    // If an AgentResponse object was returned directly
    return sanitizeAgentResponse(d);
  }

  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    throw new Error('Invalid chat response format: Empty or missing reply in chat response');
  }

  const trimmed = rawContent.trim();
  let jsonString = trimmed;

  // Strip a Markdown code block (```json ... ``` or ``` ... ```)
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    jsonString = codeBlockMatch[1].trim();
  } else {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      jsonString = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }

  try {
    const parsed = JSON.parse(jsonString);
    if (parsed && typeof parsed === 'object') {
      // If there is no reply field, show the safe reply instead of raw JSON.
      return sanitizeAgentResponse(parsed, SAFE_PARSE_FAILURE_REPLY);
    }
  } catch {
    // JSON parse failed; raw text is written only to the error log.
  }

  console.warn('[google-client] Could not parse model response as JSON; raw output:', trimmed.slice(0, 500));
  return {
    reply: SAFE_PARSE_FAILURE_REPLY,
    evidence_ids: [],
    action: 'none',
    action_args: {},
    memory_decision: {
      candidate_id: null,
      decision: 'none',
      requires_confirmation: false,
      reason: 'none',
    },
  };
}

function sanitizeAgentResponse(parsed: any, fallbackReply = ''): AgentResponse {
  const reply =
    typeof parsed.reply === 'string' && parsed.reply.trim()
      ? parsed.reply.trim()
      : fallbackReply || 'Okay.';
  const evidence_ids = Array.isArray(parsed.evidence_ids) ? parsed.evidence_ids : [];
  const action = typeof parsed.action === 'string' ? parsed.action : 'none';
  const action_args =
    parsed.action_args && typeof parsed.action_args === 'object' ? parsed.action_args : {};
  const memDec =
    parsed.memory_decision && typeof parsed.memory_decision === 'object'
      ? {
          candidate_id: parsed.memory_decision.candidate_id ?? null,
          decision: parsed.memory_decision.decision ?? 'none',
          requires_confirmation: Boolean(parsed.memory_decision.requires_confirmation),
          reason: parsed.memory_decision.reason ?? 'none',
        }
      : {
          candidate_id: null,
          decision: 'none',
          requires_confirmation: false,
          reason: 'none',
        };

  return {
    reply,
    evidence_ids,
    action: action as any,
    action_args,
    memory_decision: memDec as any,
  };
}

// Converts the embedding response body to a Float32Array vector.
export function parseEmbeddingResponse(data: unknown): Float32Array {
  if (typeof data !== 'object' || !data) {
    throw new Error('Invalid embedding response format');
  }

  const d = data as any;
  let rawList: unknown = undefined;

  // Google Gemini API: { embedding: { values: number[] } }
  if (Array.isArray(d.embedding?.values)) {
    rawList = d.embedding.values;
  } else if (Array.isArray(d.embedding)) {
    rawList = d.embedding;
  } else if (Array.isArray(d.embeddings?.[0]?.values)) {
    rawList = d.embeddings[0].values;
  } else if (Array.isArray(d.embeddings?.[0])) {
    rawList = d.embeddings[0];
  } else if (Array.isArray(d.data?.[0]?.embedding)) {
    rawList = d.data[0].embedding;
  }

  if (!Array.isArray(rawList)) {
    throw new Error('Invalid embedding response format: Missing or invalid embeddings in response');
  }

  return Float32Array.from(rawList);
}
