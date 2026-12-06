/**
 * M2 memory retrieval via evidence-backed graph search.
 *
 * This module first runs M1 vector search to find the top-scoring seed
 * entities; then walks at most 2 hops over the graph and packs
 * neighbor entities and relations within the shared 700-token budget.
 *
 * Input: query vector, GraphStore and entity embedding map.
 * Output: M2RetrievalResult (seeds, graph entities, relations, evidence, text).
 * Role in the project: starts from the same search as M1 and expands via relation hops.
 */
import type { Entity, EntityId, EventId, Relation, RelationId } from '../../domain/types.js';
import type { GraphStore } from '../graph/graph-store.js';
import { traverseGraph } from '../graph/traversal.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS, estimateTokens, packWithinBudget } from './budget.js';
import { retrieveM1Entities, formatEntitySummary } from './m1-vector.js';

/**
 * M2 retrieval result: seeds, graph entities, relations, evidence and text.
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
 * Converts a relation into a single line of text with the names of both endpoints.
 */
export function formatRelationSummary(relation: Relation, graph: GraphStore): string {
  const fromName = graph.getEntity(relation.from_entity_id)?.name ?? relation.from_entity_id;
  const toName = graph.getEntity(relation.to_entity_id)?.name ?? relation.to_entity_id;
  return `[RELATION: ${relation.type}] ${fromName} -> ${toName} [Evidence: ${relation.evidence_ids.join(', ')}]`;
}

/**
 * M2 evidence-backed graph search:
 * starts from the top-scoring seed entities of M1 vector search,
 * walks at most 2 hops over the graph and packs within the shared 700-token budget
 * in seed-ranked priority order (all seeds -> seed[0] 1-hop & 2-hop -> seed[1] 1-hop & 2-hop ...).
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

  // Step 1: determine seed entities via M1 vector search
  const m1Result = retrieveM1Entities(queryEmbedding, allEntities, entityEmbeddings, budgetTokens);
  // Selects the top seedTopK entities of the M1 result as seeds.
  const seedEntities = m1Result.retrievedEntities.slice(0, seedTopK);
  const seedIds = seedEntities.map(e => e.entity_id);

  // Step 2: graph traversal of at most 2 hops
  const traversal = traverseGraph(graph, seedIds, maxHops, 20);

  // Step 3: pack seeds, then each seed's 1-hop and 2-hop neighborhood in descending seed rank order
  // so higher-ranked seeds are never starved of their 2-hop context by lower-ranked distractor seeds.
  type PackItem = { type: 'entity'; data: Entity } | { type: 'relation'; data: Relation };
  const itemsToPack: PackItem[] = [];
  const addedEntityIds = new Set<EntityId>();
  const addedRelationIds = new Set<RelationId>();
  const traversedRelSet = new Set<RelationId>(traversal.traversedRelations.map((r) => r.relation_id));
  const entityMap = new Map<EntityId, Entity>(traversal.visitedEntities.map((e) => [e.entity_id, e]));

  const pushEntity = (ent: Entity | undefined) => {
    if (ent && !addedEntityIds.has(ent.entity_id)) {
      addedEntityIds.add(ent.entity_id);
      itemsToPack.push({ type: 'entity', data: ent });
    }
  };
  const pushRelation = (rel: Relation) => {
    if (!addedRelationIds.has(rel.relation_id)) {
      addedRelationIds.add(rel.relation_id);
      itemsToPack.push({ type: 'relation', data: rel });
    }
  };

  // Hop 0: seed entities first
  for (const seed of traversal.seedEntities) {
    pushEntity(seed);
  }

  // Per-seed 1-hop -> 2-hop expansion within the traversed subgraph
  for (const seed of traversal.seedEntities) {
    const hop1Neighbors: EntityId[] = [];
    for (const rel of graph.getAdjacentRelations(seed.entity_id)) {
      if (!traversedRelSet.has(rel.relation_id)) continue;
      pushRelation(rel);
      const otherId = rel.from_entity_id === seed.entity_id ? rel.to_entity_id : rel.from_entity_id;
      pushEntity(entityMap.get(otherId));
      if (traversal.hopsMap.get(otherId) === 1) {
        hop1Neighbors.push(otherId);
      }
    }
    if (maxHops >= 2) {
      for (const h1Id of hop1Neighbors) {
        for (const rel of graph.getAdjacentRelations(h1Id)) {
          if (!traversedRelSet.has(rel.relation_id)) continue;
          pushRelation(rel);
          const h2Id = rel.from_entity_id === h1Id ? rel.to_entity_id : rel.from_entity_id;
          pushEntity(entityMap.get(h2Id));
        }
      }
    }
  }

  // Any remaining visited entities or relations
  for (const ent of traversal.visitedEntities) pushEntity(ent);
  for (const rel of traversal.traversedRelations) pushRelation(rel);

  const headerOverheadTokens = estimateTokens(
    '=== VERIFIED ENTITIES ===\n=== EVIDENCE-BACKED GRAPH RELATIONS (Max 2 Hops) ===\n',
  );
  const itemBudget = Math.max(1, budgetTokens - headerOverheadTokens);

  // Packs entities and relations within the shared token budget (including headers).
  const packed = packWithinBudget(
    itemsToPack,
    item => (item.type === 'entity' ? formatEntitySummary(item.data) : formatRelationSummary(item.data, graph)),
    itemBudget,
  );

  const finalEntities: Entity[] = [];
  const finalRelations: Relation[] = [];
  const evidenceIds: EventId[] = [];

  // Splits packed items into entity and relation lists and collects evidence.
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

  // Renders entities and relations as text under section headers.
  const formattedLines: string[] = [];
  if (finalEntities.length > 0) {
    formattedLines.push('=== VERIFIED ENTITIES ===');
    formattedLines.push(...finalEntities.map(formatEntitySummary));
  }
  if (finalRelations.length > 0) {
    formattedLines.push('=== EVIDENCE-BACKED GRAPH RELATIONS (Max 2 Hops) ===');
    formattedLines.push(...finalRelations.map(r => formatRelationSummary(r, graph)));
  }

  const formattedPrompt = formattedLines.length > 0
    ? formattedLines.join('\n')
    : 'No relevant memory records found.';

  const totalTokens = formattedLines.length > 0 ? estimateTokens(formattedPrompt) : 0;

  return {
    seedEntities,
    graphEntities: finalEntities,
    traversedRelations: finalRelations,
    evidenceIds,
    totalTokens,
    formattedPrompt,
  };
}
