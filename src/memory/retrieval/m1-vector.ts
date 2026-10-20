/**
 * M1 vektor benzerligi ile hafiza getirme.
 *
 * Bu modul, dogrulanmis varliklarin gomme (embedding) vektorleri ile sorgu
 * vektoru arasindaki kosinus benzerligini hesaplar; varliklari benzerlige
 * gore siralayip 700 token butcesine gore paketler.
 *
 * Girdi: sorgu vektoru, varliklar ve varlik gomme haritasi.
 * Cikti: M1RetrievalResult (sirali varliklar, kanitlar, token ve metin).
 * Projedeki rolu: dogrulanmis kayitlari vektor benzerligiyle getiren yontemdir.
 */
import type { Entity, EventId } from '../../domain/types.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS, packWithinBudget } from './budget.js';

/**
 * Iki vektor arasindaki kosinus benzerligini hesaplar; uyumsuzlukta 0 dondurur.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  // Boyutlar uyusmuyorsa veya bos ise benzerlik 0 kabul edilir.
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const valA = a[i]!;
    const valB = b[i]!;
    dot += valA * valB;
    normA += valA * valA;
    normB += valB * valB;
  }
  // Paydada normlarin carpiminin karekoku; sifir ise 0 dondurur.
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dot / denominator;
}

/**
 * Benzerlik skoru ile birlikte bir varligi tasir.
 */
export interface ScoredEntity {
  readonly entity: Entity;
  readonly similarity: number;
}

/**
 * M1 getirmesinin sonucu: sirali varliklar, kanit kimlikleri, token ve metin.
 */
export interface M1RetrievalResult {
  readonly retrievedEntities: readonly Entity[];
  readonly scoredEntities: readonly ScoredEntity[];
  readonly evidenceIds: readonly EventId[];
  readonly totalTokens: number;
  readonly formattedPrompt: string;
}

/**
 * Bir varligi tek satirlik, modele verilecek metne cevirir.
 */
export function formatEntitySummary(entity: Entity): string {
  const posStr = entity.position ? `(${entity.position.x}, ${entity.position.y}, ${entity.position.z})` : 'bilinmiyor';
  return `[${entity.type.toUpperCase()}] ${entity.name} - Konum: ${posStr} [Dayanak: ${entity.evidence_ids.join(', ')}]`;
}

/**
 * M1 vektör araması: Doğrulanmış varlıkların gömme vektörleri ile sorgu benzerliğini hesaplar,
 * en yüksek benzerliğe göre sıralar ve 700 token bütçesine göre paketler.
 */
export function retrieveM1Entities(
  queryEmbedding: Float32Array,
  entities: readonly Entity[],
  entityEmbeddings: ReadonlyMap<string, Float32Array>,
  budgetTokens: number = DEFAULT_MEMORY_BUDGET_TOKENS,
): M1RetrievalResult {
  const scored: ScoredEntity[] = [];

  // Her varlik icin gomme varsa kosinus benzerligi, yoksa 0 skor hesaplar.
  for (const entity of entities) {
    const emb = entityEmbeddings.get(entity.entity_id);
    const sim = emb ? cosineSimilarity(queryEmbedding, emb) : 0;
    scored.push({ entity, similarity: sim });
  }

  // Benzerliğe göre azalan sıralama
  scored.sort((a, b) => b.similarity - a.similarity);

  // Sirali adaylari token butcesine sigdiracak sekilde paketler.
  const packResult = packWithinBudget(
    scored,
    item => formatEntitySummary(item.entity),
    budgetTokens,
  );

  // Pakete giren varliklarin dayanak olay kimliklerini tekille toplar.
  const retrieved = packResult.items.map(i => i.entity);
  const evidenceIds: EventId[] = [];
  for (const ent of retrieved) {
    for (const eid of ent.evidence_ids) {
      if (!evidenceIds.includes(eid)) {
        evidenceIds.push(eid);
      }
    }
  }

  // Getirilen varliklar icin okunabilir bir metin istemi olusturur.
  const formattedPrompt = retrieved.length > 0
    ? retrieved.map(formatEntitySummary).join('\n')
    : 'İlgili hafıza kaydı bulunamadı.';

  return {
    retrievedEntities: retrieved,
    scoredEntities: scored,
    evidenceIds,
    totalTokens: packResult.totalTokens,
    formattedPrompt,
  };
}
