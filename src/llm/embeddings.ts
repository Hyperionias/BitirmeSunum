/**
 * Metin gomme (embedding) hizmeti.
 *
 * Bu modul, Ollama uzerinden metin icin sabit boyutlu bir gomme vektoru uretir.
 * Girdi: ham metin. Cikti: Float32Array biciminde sayisal vektor.
 * Projedeki rolu: hafiza kayitlari ile sorgular arasinda vektor benzerligi aramasi
 * yapilabilmesi icin metinleri vektore cevirir (M1 ve M2 bellek yontemlerinin temeli).
 */
import type { AppConfig } from '../config/schema.js';
import type { OllamaClient } from './ollama-client.js';

// Metin gomme vektoru ureten hizmetin dis arayuzu.
export interface EmbeddingService {
  // Verilen metni gomme vektorune cevirir; sonuc Float32Array olarak doner.
  generateTextEmbedding: (text: string) => Promise<Float32Array>;
}

// Ollama'nin dondurmesi beklenen sabit vektor boyutu.
const EMBEDDING_DIMENSION = 4096;

// Ollama istemcisi ve uygulama ayarlarindan somut bir gomme hizmeti olusturur.
export function createEmbeddingService(ollamaClient: OllamaClient, config: AppConfig): EmbeddingService {
  // Istek zaman asimi suresi ayarlardan alinir.
  const requestTimeoutMs = config.ollama.request_timeout_ms;
  // Son kullanilan model adi tutulur; model degisirse uyari verilir.
  let lastModel = '';

  return {
    generateTextEmbedding: async (text) => {
      // Bos veya yalnizca bosluk iceren metin reddedilir.
      if (!text.trim()) {
        throw new Error('Input text cannot be empty or only whitespace');
      }

      // Model kontrolü
      const model = config.ollama.embedding_model ?? 'llama3.2-16b:latest';
      if (model !== lastModel) {
        console.warn(`Embedding model changed from "${lastModel}" to "${model}". This may cause inconsistencies.`);
        lastModel = model;
      }

      // Uzun suren istegi yakalamak icin zaman asimi mekanizmasi kurulur.
      let timeoutId: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('Embedding request timed out'));
        }, requestTimeoutMs);
      });

      try {
        // Gomme istegi ile zaman asimi promise'i yaristirilir.
        const embedding = await Promise.race([
          ollamaClient.embed(text),
          timeoutPromise,
        ]);

        // Beklenenden farkli boyutta vektor gelirse istek reddedilir.
        if (embedding.length !== EMBEDDING_DIMENSION) {
          throw new Error(`Unexpected embedding dimension: expected ${EMBEDDING_DIMENSION}, got ${embedding.length}`);
        }
        return embedding;
      } catch (error: unknown) {
        // Zaman asimi hatasi oldugu gibi iletilir.
        if (error instanceof Error && error.message === 'Embedding request timed out') {
          throw error;
        }
        // Diger hatalar daha aciklayici bir mesajla sarilir.
        throw new Error(`Failed to generate text embedding: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        // Zamanlayici basarili veya basarisiz her durumda temizlenir.
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    },
  };
}
