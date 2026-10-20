/**
 * Dogrulanmis varlik ve iliskilerin bellek ici graf deposu.
 *
 * Bu modul, Entity ve Relation nesnelerini Map tabanli bir grafa yukler;
 * varliklarin giden (outgoing) ve gelen (incoming) iliski kumelerini
 * tutarak komsu iliski sorgularini hizli hale getirir.
 *
 * Girdi: Entity[] ve Relation[] listeleri.
 * Cikti: varlik/iliski aramalari ve komsuluk sorgulari.
 * Projedeki rolu: M2 graf taramasinin uzerinde calistigi veri yapisidir.
 */
import type { Entity, EntityId, Relation, RelationId } from '../../domain/types.js';

/**
 * Varliklari ve iliskileri tutan, komsuluk sorgusu saglayan graf yapisi.
 */
export class GraphStore {
  // Varlik ve iliski kayitlari, kimliklerine gore Map icinde tutulur.
  private readonly entities = new Map<EntityId, Entity>();
  private readonly relations = new Map<RelationId, Relation>();
  // Her varlik icin giden ve gelen iliski kimlik kumeleri.
  private readonly outgoing = new Map<EntityId, Set<RelationId>>();
  private readonly incoming = new Map<EntityId, Set<RelationId>>();

  // Baslangic varlik ve iliskilerini grafa yukler.
  constructor(entities: readonly Entity[] = [], relations: readonly Relation[] = []) {
    for (const ent of entities) {
      this.addEntity(ent);
    }
    for (const rel of relations) {
      this.addRelation(rel);
    }
  }

  // Bir varligi ekler; giden/gelen iliski kumelerini bos olarak hazirlar.
  addEntity(entity: Entity): void {
    this.entities.set(entity.entity_id, entity);
    if (!this.outgoing.has(entity.entity_id)) {
      this.outgoing.set(entity.entity_id, new Set());
    }
    if (!this.incoming.has(entity.entity_id)) {
      this.incoming.set(entity.entity_id, new Set());
    }
  }

  // Bir iliskiyi ekler ve iki ucundaki giden/gelen kumeleri gunceller.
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

  // Kimlige gore varlik dondurur; yoksa undefined.
  getEntity(id: EntityId): Entity | undefined {
    return this.entities.get(id);
  }

  // Kimlige gore iliski dondurur; yoksa undefined.
  getRelation(id: RelationId): Relation | undefined {
    return this.relations.get(id);
  }

  // Tum varliklari dizi olarak dondurur.
  getAllEntities(): readonly Entity[] {
    return Array.from(this.entities.values());
  }

  // Tum iliskileri dizi olarak dondurur.
  getAllRelations(): readonly Relation[] {
    return Array.from(this.relations.values());
  }

  // Varliktan cikan gecerli iliskileri dondurur.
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

  // Varliga gelen gecerli iliskileri dondurur.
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

  // Varligin hem gelen hem giden gecerli iliskilerini birlestirir.
  getAdjacentRelations(entityId: EntityId): readonly Relation[] {
    return [...this.getOutgoingRelations(entityId), ...this.getIncomingRelations(entityId)];
  }

  // Graf icindeki tum veri yapilarini bosaltir.
  clear(): void {
    this.entities.clear();
    this.relations.clear();
    this.outgoing.clear();
    this.incoming.clear();
  }
}
