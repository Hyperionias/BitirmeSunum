/**
 * Ollama HTTP istemcisi.
 *
 * Bu modul, Ollama'nin /chat/completions uc noktasina gidip sohbet ve gomme istekleri gonderir.
 * Girdi: istem (prompt) veya ham metin. Cikti: dogrulanmis AgentResponse veya Float32Array vektor.
 * Projedeki rolu: dil modeli ve gomme modeliyle konusan en dusuk seviye katmandir.
 */
import type { AppConfig } from '../config/schema.js';
import type { AgentResponse } from './response-schema.js';

// Sohbet ve gomme istekleri icin genel istemci arayuzu.
export interface OllamaClient {
  // Istemi modele gonderip yapilandirilmis bir AgentResponse dondurur.
  chat: (prompt: string) => Promise<AgentResponse>;
  // Metni modele gonderip gomme vektoru dondurur.
  embed: (text: string) => Promise<Float32Array>;
}

// Ayarda model belirtilmezse kullanilacak varsayilan modeller.
const DEFAULT_CHAT_MODEL = 'llama3.2-16b:latest';
const DEFAULT_EMBEDDING_MODEL = 'llama3.2-16b:latest';

// Uygulama ayarlarindan somut bir Ollama istemcisi olusturur.
export function createOllamaClient(config: AppConfig): OllamaClient {
  // Ayardaki model adlari kullanilir; bos ise varsayilanlar secilir.
  const chatModel = config.ollama.chat_model ?? DEFAULT_CHAT_MODEL;
  const embeddingModel = config.ollama.embedding_model ?? DEFAULT_EMBEDDING_MODEL;

  return {
    chat: async (prompt) => {
      // Zaman asiminda istegi iptal etmek icin AbortController kullanilir.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.ollama.request_timeout_ms);

      // Ag hatasini yakalayip anlamli bir mesajla sarmalamak icin try/catch kullanilir.
      let response: Response;
      try {
        // Sohbet istegi stream olmadan gonderilir.
        response = await fetch(`${config.ollama.base_url}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: chatModel,
            messages: [{ role: 'user', content: prompt }],
            stream: false,
          }),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        throw new Error(`Ollama chat request failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        // Zamanlayici basarili veya basarisiz her durumda temizlenir.
        clearTimeout(timeout);
      }

      // HTTP durum kodu basarisizsa hata firlatilir.
      if (!response.ok) {
        throw new Error(`Ollama chat request failed: ${response.statusText}`);
      }

      // Yanit govdesi ayristirilip AgentResponse'a donusturulur.
      const data = await response.json();
      return parseChatResponse(data);
    },
    embed: async (text) => {
      // Gomme istegi de ayni zaman asimi korumasini kullanir.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.ollama.request_timeout_ms);

      let response: Response;
      try {
        // Ollama resmi /api/embeddings uc noktasina istek atilir (OpenAI uyumlu /v1/embeddings fallback destekli).
        const endpoint = config.ollama.base_url.endsWith('/v1')
          ? `${config.ollama.base_url}/embeddings`
          : `${config.ollama.base_url}/api/embeddings`;

        const requestBody = endpoint.includes('/v1/')
          ? { model: embeddingModel, input: text }
          : { model: embeddingModel, prompt: text };

        response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        throw new Error(`Ollama embed request failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        // Zamanlayici her durumda temizlenir.
        clearTimeout(timeout);
      }

      // Basarisiz HTTP durumu hata olarak bildirilir.
      if (!response.ok) {
        throw new Error(`Ollama embed request failed: ${response.statusText}`);
      }

      // Yanit govdesi gomme vektorune cevrilir.
      const data = await response.json();
      return parseEmbeddingResponse(data);
    },
  };
}

// Sohbet yanit govdesini dogrular; JSON icerigi varsa ayristirir, yoksa duz metin olarak sarmalar.
function parseChatResponse(data: unknown): AgentResponse {
  // Yanit govdesi bir nesne olmalidir; degilse hata firlatilir.
  if (typeof data !== 'object' || !data) {
    throw new Error('Invalid chat response format');
  }

  // Ilk secenekteki mesaj nesnesi aranir (OpenAI uyumlu choices[0].message veya Ollama /api/chat message).
  const messageObj = (data as any).choices?.[0]?.message ?? (data as any).message;
  if (!messageObj || typeof messageObj !== 'object') {
    throw new Error('Invalid chat response format: Missing message in chat response');
  }

  // Yanit metni dolu bir string olmali.
  const content = messageObj.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Invalid chat response format: Empty or missing reply in chat response');
  }

  // 1. JSON ayiklama denemesi: Model ciktisi markdown kod blogu veya dogrudan JSON olabilir.
  const trimmed = content.trim();
  let jsonString = trimmed;

  // Markdown kod bloklarini (```json ... ``` veya ``` ... ```) temizle
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    jsonString = codeBlockMatch[1].trim();
  } else {
    // Metin icerisindeki ilk { ile son } arasindaki JSON adayini bul
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      jsonString = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }

  try {
    const parsed = JSON.parse(jsonString);
    if (parsed && typeof parsed === 'object') {
      const reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : trimmed;
      const evidence_ids = Array.isArray(parsed.evidence_ids) ? parsed.evidence_ids : [];
      const action = typeof parsed.action === 'string' ? parsed.action : 'none';
      const action_args = parsed.action_args && typeof parsed.action_args === 'object' ? parsed.action_args : {};
      const memDec = parsed.memory_decision && typeof parsed.memory_decision === 'object'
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
  } catch {
    // JSON parse basarisiz olursa duz metin olarak asagida devam eder.
  }

  // Model yalnizca duz metin dondurdugunde diger alanlar guvenli varsayilanlarla doldurulur.
  return {
    reply: trimmed,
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

// Gomme yanit govdesini dogrular ve Float32Array vektorune cevirir.
function parseEmbeddingResponse(data: unknown): Float32Array {
  // Yanit govdesi bir nesne olmali.
  if (typeof data !== 'object' || !data) {
    throw new Error('Invalid embedding response format');
  }

  // Ollama standart /api/embeddings: { embedding: number[] }
  // Ollama standart /api/embed: { embeddings: number[][] }
  // OpenAI uyumlu /v1/embeddings: { data: [{ embedding: number[] }] }
  // Mock veya eski format: choices[0].message.embeddings
  const d = data as any;
  let rawList: unknown = undefined;

  if (Array.isArray(d.embedding)) {
    rawList = d.embedding;
  } else if (Array.isArray(d.embeddings?.[0])) {
    rawList = d.embeddings[0];
  } else if (Array.isArray(d.data?.[0]?.embedding)) {
    rawList = d.data[0].embedding;
  } else if (Array.isArray(d.choices?.[0]?.message?.embeddings)) {
    rawList = d.choices[0].message.embeddings;
  }

  if (!Array.isArray(rawList)) {
    throw new Error('Invalid embedding response format: Missing or invalid embeddings in response');
  }

  // Dizi, tip guvenligi icin Float32Array'e donusturulur.
  return Float32Array.from(rawList);
}
