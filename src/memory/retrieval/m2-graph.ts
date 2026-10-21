/**
 * M2 kanitli graf aramasi ile hafiza getirme.
 *
 * Bu modul, once M1 vektor aramasini calistirip en yuksek skorlu seed
 * varliklari bulur; ardindan graf uzerinde en fazla 2 adim ilerleyerek
 * komsu varlik ve iliskileri ortak 700 token butcesine gore paketler.
 *
 * Girdi: sorgu vektoru, GraphStore ve varlik gomme haritasi.
 * Cikti: M2RetrievalResult (seed, graf varliklari, iliskiler, kanitlar, metin).
 * Projedeki rolu: M1 ile ayni aramadan baslayip iliski adimlariyla genisleyen yontemdir.
 */
import type { Entity, EventId, Relation } from '../../domain/types.js';
import type { GraphStore } from '../graph/graph-store.js';
import { traverseGraph } from '../graph/traversal.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS, packWithinBudget } from './budget.js';
import { retrieveM1Entities, formatEntitySummary } from './m1-vector.js';

/**
 * M2 getirmesinin sonucu: seed, graf varliklari, iliskiler, kanitlar ve metin.
 */
export interface M2RetrievalResult {
  readonly seedEntities: readonly Entity[];
  readonly graphEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
  readonly evidenceIds: readonly EventId[];
  readonly totalTokens: number;
  readonly formattedPrompt: string;
}

/**
 * Bir iliskiyi, iki ucundaki varlik adlariyla tek satirlik metne cevirir.
 */
export function formatRelationSummary(relation: Relation, graph: GraphStore): string {
  const fromName = graph.getEntity(relation.from_entity_id)?.name ?? relation.from_entity_id;
  const toName = graph.getEntity(relation.to_entity_id)?.name ?? relation.to_entity_id;
  return `[İLİŞKİ: ${relation.type}] ${fromName} -> ${toName} [Dayanak: ${relation.evidence_ids.join(', ')}]`;
}

/**
 * M2 kanitli graf aramasi:
 * M1 vektor aramasinin en yuksek skorlu seed varliklarindan baslar,
 * graf uzerinden en fazla 2 adim ilerler ve ortak 700 token butcesine gore paketler.
 */
export function retrieveM2Graph(
  queryEmbedding: Float32Array,
  graph: GraphStore,
  entityEmbeddings: ReadonlyMap<string, Float32Array>,
  seedTopK: number = 3,
  maxHops: number = 2,
  budgetTokens: number = DEFAULT_MEMORY_BUDGET_TOKENS,
): M2RetrievalResult {
  const allEntities = graph.getAllEntities();

  // 1. Adim: M1 vektor aramasi ile tohum (seed) varliklari belirle
  const m1Result = retrieveM1Entities(queryEmbedding, allEntities, entityEmbeddings, budgetTokens);
  // M1 sonucunun en ust seedTopK varligini tohum olarak secer.
  const seedEntities = m1Result.retrievedEntities.slice(0, seedTopK);
  const seedIds = seedEntities.map(e => e.entity_id);

  // 2. Adim: En fazla 2 adim graf taramasi
  const traversal = traverseGraph(graph, seedIds, maxHops, 20);

  // 3. Adim: Tohum varliklari, komsulari ve iliskileri 700 token butcesinde paketle
  // Paketlenecek ogeleri varlik ya da iliski olarak tek tipte toplar.
  type PackItem = { type: 'entity'; data: Entity } | { type: 'relation'; data: Relation };
  const itemsToPack: PackItem[] = [];

  // Graf taramasindaki varliklari ve iliskileri paket listesine ekler.
  for (const ent of traversal.visitedEntities) {
    itemsToPack.push({ type: 'entity', data: ent });
  }
  for (const rel of traversal.traversedRelations) {
    itemsToPack.push({ type: 'relation', data: rel });
  }

  // Ortak token butcesine gore varlik ve iliskileri paketler.
  const packed = packWithinBudget(
    itemsToPack,
    item => (item.type === 'entity' ? formatEntitySummary(item.data) : formatRelationSummary(item.data, graph)),
    budgetTokens,
  );

  const finalEntities: Entity[] = [];
  const finalRelations: Relation[] = [];
  const evidenceIds: EventId[] = [];

  // Paketlenen ogeleri varlik ve iliski listelerine ayirip kanitlari toplar.
  for (const item of packed.items) {
    if (item.type === 'entity') {
      finalEntities.push(item.data);
      for (const eid of item.data.evidence_ids) {
        if (!evidenceIds.includes(eid)) evidenceIds.push(eid);
      }
    } else {
      finalRelations.push(item.data);
      for (const eid of item.data.evidence_ids) {
        if (!evidenceIds.includes(eid)) evidenceIds.push(eid);
      }
    }
  }

  // Varlik ve iliskileri baslikli bolumler halinde metne cevirir.
  const formattedLines: string[] = [];
  if (finalEntities.length > 0) {
    formattedLines.push('=== DOĞRULANMIŞ VARLIKLAR ===');
    formattedLines.push(...finalEntities.map(formatEntitySummary));
  }
  if (finalRelations.length > 0) {
    formattedLines.push('=== KANITLI GRAF İLİŞKİLERİ (Azami 2 Adım) ===');
    formattedLines.push(...finalRelations.map(r => formatRelationSummary(r, graph)));
  }

  const formattedPrompt = formattedLines.length > 0
    ? formattedLines.join('\n')
    : 'İlgili hafıza kaydı bulunamadı.';

  return {
    seedEntities,
    graphEntities: finalEntities,
    traversedRelations: finalRelations,
    evidenceIds,
    totalTokens: packed.totalTokens,
    formattedPrompt,
  };
}
