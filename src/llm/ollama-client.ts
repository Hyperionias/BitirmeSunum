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
        // Gomme icin return_embeddings bayragi acilir.
        response = await fetch(`${config.ollama.base_url}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: embeddingModel,
            messages: [{ role: 'user', content: text }],
            stream: false,
            generation_config: { return_embeddings: true },
          }),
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

// Sohbet yanit govdesini dogrular ve varsayilan alanlarla doldurulmus bir AgentResponse dondurur.
function parseChatResponse(data: unknown): AgentResponse {
  // Yanit govdesi bir nesne olmalidir; degilse hata firlatilir.
  if (typeof data !== 'object' || !data) {
    throw new Error('Invalid chat response format');
  }

  // Ilk secenekteki mesaj nesnesi aranir.
  const messages = (data as any).choices?.[0]?.message;
  if (!messages || typeof messages !== 'object') {
    throw new Error('Invalid chat response format: Missing message in chat response');
  }

  // Yanit metni dolu bir string olmali.
  const content = messages.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Invalid chat response format: Empty or missing reply in chat response');
  }

  // Model yalnizca duz metin dondurdugunde diger alanlar guvenli varsayilanlarla doldurulur.
  return {
    reply: content,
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

  // Mesaj icindeki gomme dizisi aranir.
  const embeddings = (data as any).choices?.[0]?.message?.embeddings;
  if (!Array.isArray(embeddings)) {
    throw new Error('Invalid embedding response format: Missing or invalid embeddings in response');
  }

  // Dizi, tip guvenligi icin Float32Array'e donusturulur.
  return Float32Array.from(embeddings);
}
