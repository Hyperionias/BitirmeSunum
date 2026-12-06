/**
 * Graph traversal logic.
 *
 * This module performs a BFS-like walk over the graph starting from seed
 * entities. It limits the maximum number of hops and follows only valid
 * relations; the result is collected in a TraversalResult.
 *
 * Input: GraphStore, seed entity IDs, max hops and relation count.
 * Output: TraversalResult (seeds, visited entities, relations, hop map).
 * Role in the project: lets the M2 method expand neighbor records over the graph.
 */
import type { Entity, EntityId, Relation } from '../../domain/types.js';
import type { GraphStore } from './graph-store.js';

/**
 * Graph traversal result: seeds, visited entities, relations and hop counts.
 */
export interface TraversalResult {
  readonly seedEntities: readonly Entity[];
  readonly visitedEntities: readonly Entity[];
  readonly traversedRelations: readonly Relation[];
  readonly hopsMap: ReadonlyMap<EntityId, number>;
}

/**
 * Traverses the graph from seed entities for at most maxHops (max 2) hops.
 * Follows only valid (valid: true) relations that have evidence.
 */
export function traverseGraph(
  graph: GraphStore,
  seedEntityIds: readonly EntityId[],
  maxHops: number = 2,
  maxRelations: number = 20,
): TraversalResult {
  // Clamps max hops to the 1..2 range (experiment rule: at most 2 hops).
  const effectiveMaxHops = Math.min(Math.max(1, maxHops), 2);
  const visitedEntityIds = new Set<EntityId>();
  const visitedEntities: Entity[] = [];
  const traversedRelationIds = new Set<string>();
  const traversedRelations: Relation[] = [];
  const hopsMap = new Map<EntityId, number>();

  const seeds: Entity[] = [];
  const queue: { entityId: EntityId; hop: number }[] = [];

  // Registers seed entities and enqueues them at hop 0.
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

  // Expands toward neighbor entities until the queue is empty.
  while (queue.length > 0) {
    const { entityId, hop } = queue.shift()!;
    // Nodes that reached max hops are not expanded further.
    if (hop >= effectiveMaxHops) continue;

    const adjacent = graph.getAdjacentRelations(entityId);
    for (const rel of adjacent) {
      // Stops traversal if the relation limit is reached.
      if (traversedRelations.length >= maxRelations) break;
      // Enforce valid, evidence-backed relations only.
      if (!rel.valid || rel.evidence_ids.length === 0) continue;
      // Does not follow the same relation more than once.
      if (traversedRelationIds.has(rel.relation_id)) continue;

      traversedRelationIds.add(rel.relation_id);
      traversedRelations.push(rel);

      // Determines the neighbor at the other end of the relation.
      const neighborId = rel.from_entity_id === entityId ? rel.to_entity_id : rel.from_entity_id;
      // Visits and enqueues the neighbor if not seen before.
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
