/**
 * Graf taramasi (traversal) mantigi.
 *
 * Bu modul, seed varliklardan baslayarak graf uzerinde BFS benzeri bir
 * gezinme yapar. Gidilecek azami adim sayisini sinirlar ve yalnizca gecerli
 * iliskileri takip eder; sonucu TraversalResult icinde toplar.
 *
 * Girdi: GraphStore, baslangic varlik kimlikleri, azami adim ve iliski sayisi.
 * Cikti: TraversalResult (seed, ziyaret edilen varliklar, iliskiler, adim haritasi).
 * Projedeki rolu: M2 yonteminin graf uzerinde komsu kayitlari genisletmesini saglar.
 */
import type { Entity, EntityId, Relation } from '../../domain/types.js';
import type { GraphStore } from './graph-store.js';

/**
 * Graf taramasi sonucu: tohumlar, ziyaret edilenler, iliskiler ve adim sayilari.
 */
export interface TraversalResult {
  readonly seedEntities: readonly Entity[];
  readonly visitedEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
  readonly hopsMap: ReadonlyMap<EntityId, number>;
}

/**
 * Başlangıç (seed) varlıklarından başlayarak en fazla maxHops (en fazla 2) adım graf taraması yapar.
 * Yalnızca geçerli (valid: true) ve dayanağı olan ilişkileri takip eder.
 */
export function traverseGraph(
  graph: GraphStore,
  seedEntityIds: readonly EntityId[],
  maxHops: number = 2,
  maxRelations: number = 20,
): TraversalResult {
  // Azami adim sayisini 1..2 araligina sabitler (deney kurali: en fazla 2 adim).
  const effectiveMaxHops = Math.min(Math.max(1, maxHops), 2);
  const visitedEntityIds = new Set<EntityId>();
  const visitedEntities: Entity[] = [];
  const traversedRelationIds = new Set<string>();
  const traversedRelations: Relation[] = [];
  const hopsMap = new Map<EntityId, number>();

  const seeds: Entity[] = [];
  const queue: { entityId: EntityId; hop: number }[] = [];

  // Seed varliklari grafa kaydedip kuyruga 0. adimdan ekler.
  for (const seedId of seedEntityIds) {
    const ent = graph.getEntity(seedId);
    if (ent) {
      seeds.push(ent);
      visitedEntityIds.add(seedId);
      visitedEntities.push(ent);
      hopsMap.set(seedId, 0);
      queue.push({ entityId: seedId, hop: 0 });
    }
  }

  // Kuyruk bosalana kadar komsu varliklara dogru genisler.
  while (queue.length > 0) {
    const { entityId, hop } = queue.shift()!;
    // Azami adima ulasan dugumlerden daha fazla genislenmez.
    if (hop >= effectiveMaxHops) continue;

    const adjacent = graph.getAdjacentRelations(entityId);
    for (const rel of adjacent) {
      // Iliski limitine ulasildiysa taramayi durdurur.
      if (traversedRelations.length >= maxRelations) break;
      // Ayni iliskiyi birden fazla izlemez.
      if (traversedRelationIds.has(rel.relation_id)) continue;

      traversedRelationIds.add(rel.relation_id);
      traversedRelations.push(rel);

      // Iliskinin diger ucundaki komsuyu belirler.
      const neighborId = rel.from_entity_id === entityId ? rel.to_entity_id : rel.from_entity_id;
      // Komsu daha once gorulmediyse ziyaret eder ve kuyruga ekler.
      if (!visitedEntityIds.has(neighborId)) {
        visitedEntityIds.add(neighborId);
        const neighborEnt = graph.getEntity(neighborId);
        if (neighborEnt) {
          visitedEntities.push(neighborEnt);
          hopsMap.set(neighborId, hop + 1);
          queue.push({ entityId: neighborId, hop: hop + 1 });
        }
      }
    }
  }

  return {
    seedEntities: seeds,
    visitedEntities,
    traversedRelations,
    hopsMap,
  };
}
