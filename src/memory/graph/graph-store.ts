/**
 * In-memory graph store of verified entities and relations.
 *
 * This module loads Entity and Relation objects into a Map-based graph;
 * it keeps outgoing and incoming relation sets per entity
 * to make neighbor relation queries fast.
 *
 * Input: Entity[] and Relation[] lists.
 * Output: entity/relation lookups and neighborhood queries.
 * Role in the project: the data structure M2 graph traversal runs on.
 */
import type { Entity, EntityId, Relation, RelationId } from '../../domain/types.js';

/**
 * Graph structure holding entities and relations, providing neighborhood queries.
 */
export class GraphStore {
  // Entity and relation records are kept in Maps keyed by ID.
  private readonly entities = new Map<EntityId, Entity>();
  private readonly relations = new Map<RelationId, Relation>();
  // Outgoing and incoming relation ID sets for each entity.
  private readonly outgoing = new Map<EntityId, Set<RelationId>>();
  private readonly incoming = new Map<EntityId, Set<RelationId>>();

  // Loads initial entities and relations into the graph.
  constructor(entities: readonly Entity[] = [], relations: readonly Relation[] = []) {
    for (const ent of entities) {
      this.addEntity(ent);
    }
    for (const rel of relations) {
      this.addRelation(rel);
    }
  }

  // Adds an entity; initializes empty outgoing/incoming relation sets.
  addEntity(entity: Entity): void {
    this.entities.set(entity.entity_id, entity);
    if (!this.outgoing.has(entity.entity_id)) {
      this.outgoing.set(entity.entity_id, new Set());
    }
    if (!this.incoming.has(entity.entity_id)) {
      this.incoming.set(entity.entity_id, new Set());
    }
  }

  // Adds a relation and updates the outgoing/incoming sets at both ends.
  addRelation(relation: Relation): void {
    this.relations.set(relation.relation_id, relation);

    if (!this.outgoing.has(relation.from_entity_id)) {
      this.outgoing.set(relation.from_entity_id, new Set());
    }
    this.outgoing.get(relation.from_entity_id)!.add(relation.relation_id);

    if (!this.incoming.has(relation.to_entity_id)) {
      this.incoming.set(relation.to_entity_id, new Set());
    }
    this.incoming.get(relation.to_entity_id)!.add(relation.relation_id);
  }

  // Returns an entity by ID; undefined if missing.
  getEntity(id: EntityId): Entity | undefined {
    return this.entities.get(id);
  }

  // Returns a relation by ID; undefined if missing.
  getRelation(id: RelationId): Relation | undefined {
    return this.relations.get(id);
  }

  // Returns all entities as an array.
  getAllEntities(): readonly Entity[] {
    return Array.from(this.entities.values());
  }

  // Returns all relations as an array.
  getAllRelations(): readonly Relation[] {
    return Array.from(this.relations.values());
  }

  // Returns valid relations leaving the entity.
  getOutgoingRelations(entityId: EntityId): readonly Relation[] {
    const relIds = this.outgoing.get(entityId);
    if (!relIds) return [];
    const list: Relation[] = [];
    for (const id of relIds) {
      const rel = this.relations.get(id);
      if (rel && rel.valid) list.push(rel);
    }
    return list;
  }

  // Returns valid relations entering the entity.
  getIncomingRelations(entityId: EntityId): readonly Relation[] {
    const relIds = this.incoming.get(entityId);
    if (!relIds) return [];
    const list: Relation[] = [];
    for (const id of relIds) {
      const rel = this.relations.get(id);
      if (rel && rel.valid) list.push(rel);
    }
    return list;
  }

  // Combines both incoming and outgoing valid relations of the entity.
  getAdjacentRelations(entityId: EntityId): readonly Relation[] {
    return [...this.getOutgoingRelations(entityId), ...this.getIncomingRelations(entityId)];
  }

  // Clears all data structures in the graph.
  clear(): void {
    this.entities.clear();
    this.relations.clear();
    this.outgoing.clear();
    this.incoming.clear();
  }
}
