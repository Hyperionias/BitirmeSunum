/**
 * graph.test.ts - Graf deposu ve graf taramasi birim testleri.
 *
 * Bu dosya src/memory/graph/ altindaki modulleri test eder:
 *   - GraphStore: Varliklarin ve iliskilerin bellek ici indekslenmesi ve yonlu sorgulanmasi.
 *   - traverseGraph: Seed varliklardan baslayarak en fazla 2 adim (max_hops: 2) kuraliyla graf gezintisi.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, Relation } from '../../src/domain/types.js';
import { GraphStore } from '../../src/memory/graph/graph-store.js';
import { traverseGraph } from '../../src/memory/graph/traversal.js';

describe('GraphStore & Traversal Tests', () => {
  // Test dugumleri (varliklar).
  const e1: Entity = {
    entity_id: 'ent_base',
    type: 'place',
    name: 'Ana Üs',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 0, y: 64, z: 0 },
    evidence_ids: ['evt_1'],
    source: 'player_statement',
    observed_at: '2026-10-20T12:00:00Z',
  };

  const e2: Entity = {
    entity_id: 'ent_chest',
    type: 'chest',
    name: 'Depo Sandığı',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 5, y: 64, z: 0 },
    evidence_ids: ['evt_2'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:01:00Z',
  };

  const e3: Entity = {
    entity_id: 'ent_mine',
    type: 'resource',
    name: 'Demir Madeni',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 20, y: 50, z: 10 },
    evidence_ids: ['evt_3'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:02:00Z',
  };

  const e4: Entity = {
    entity_id: 'ent_deep_cave',
    type: 'place',
    name: 'Derin Mağara',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 50, y: 20, z: 30 },
    evidence_ids: ['evt_4'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:03:00Z',
  };

  // Dugumler arasi baglar: e1 -> e2 (1. hop), e2 -> e3 (2. hop), e3 -> e4 (3. hop).
  const r1: Relation = {
    relation_id: 'rel_1',
    from_entity_id: 'ent_base',
    to_entity_id: 'ent_chest',
    type: 'near',
    valid: true,
    evidence_ids: ['evt_rel_1'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:05:00Z',
  };

  const r2: Relation = {
    relation_id: 'rel_2',
    from_entity_id: 'ent_chest',
    to_entity_id: 'ent_mine',
    type: 'near',
    valid: true,
    evidence_ids: ['evt_rel_2'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:06:00Z',
  };

  const r3: Relation = {
    relation_id: 'rel_3',
    from_entity_id: 'ent_mine',
    to_entity_id: 'ent_deep_cave',
    type: 'near',
    valid: true,
    evidence_ids: ['evt_rel_3'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:07:00Z',
  };

  // GraphStore sinifinin varlik ve iliskileri basariyla indeksledigini test eder.
  it('graf mağazası varlık ve ilişkileri doğru indeksler', () => {
    const graph = new GraphStore([e1, e2, e3], [r1, r2]);
    assert.equal(graph.getAllEntities().length, 3);
    assert.equal(graph.getAllRelations().length, 2);
    assert.equal(graph.getEntity('ent_base')?.name, 'Ana Üs');
    assert.equal(graph.getOutgoingRelations('ent_base').length, 1);
  });

  // Graf taramasinin en fazla 2 adim ilerledigini ve 3. adimdaki dugumu kesinlikle almadigini dogrular.
  it('en fazla 2 adım (max_hops: 2) kuralını sıkı şekilde uygular', () => {
    const graph = new GraphStore([e1, e2, e3, e4], [r1, r2, r3]);

    // e1 seed olarak baslandiginda:
    // Hop 0: e1
    // Hop 1: e2 (r1 ile)
    // Hop 2: e3 (r2 ile)
    // Hop 3: e4 (r3 ile) -> 2 adimdan fazla oldugu icin DAHIL EDILMEMELI!
    const result = traverseGraph(graph, ['ent_base'], 2);

    const visitedIds = result.visitedEntities.map(e => e.entity_id);
    assert.ok(visitedIds.includes('ent_base'));
    assert.ok(visitedIds.includes('ent_chest'));
    assert.ok(visitedIds.includes('ent_mine'));
    assert.equal(visitedIds.includes('ent_deep_cave'), false, '3. adımdaki e4 taranmamalıdır.');

    assert.equal(result.hopsMap.get('ent_base'), 0);
    assert.equal(result.hopsMap.get('ent_chest'), 1);
    assert.equal(result.hopsMap.get('ent_mine'), 2);
    assert.equal(result.hopsMap.get('ent_deep_cave'), undefined);
  });
});
