/**
 * graph.test.ts - Graph store and graph traversal unit tests.
 *
 * This file tests the modules under src/memory/graph/:
 *   - GraphStore: in-memory indexing and directed querying of entities and relations.
 *   - traverseGraph: graph traversal from seed entities with the max 2 hops (max_hops: 2) rule.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, Relation } from '../../src/domain/types.js';
import { GraphStore } from '../../src/memory/graph/graph-store.js';
import { traverseGraph } from '../../src/memory/graph/traversal.js';

describe('GraphStore & Traversal Tests', () => {
  // Test nodes (entities).
  const e1: Entity = {
    entity_id: 'ent_base',
    type: 'place',
    name: 'Main Base',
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
    name: 'Storage Chest',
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
    name: 'Iron Mine',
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
    name: 'Deep Cave',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 50, y: 20, z: 30 },
    evidence_ids: ['evt_4'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:03:00Z',
  };

  // Links between nodes: e1 -> e2 (hop 1), e2 -> e3 (hop 2), e3 -> e4 (hop 3).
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

  // Tests that GraphStore indexes entities and relations successfully.
  it('graph store indexes entities and relations correctly', () => {
    const graph = new GraphStore([e1, e2, e3], [r1, r2]);
    assert.equal(graph.getAllEntities().length, 3);
    assert.equal(graph.getAllRelations().length, 2);
    assert.equal(graph.getEntity('ent_base')?.name, 'Main Base');
    assert.equal(graph.getOutgoingRelations('ent_base').length, 1);
  });

  // Verifies that traversal goes at most 2 hops and never takes the node at hop 3.
  it('strictly enforces the max 2 hops (max_hops: 2) rule', () => {
    const graph = new GraphStore([e1, e2, e3, e4], [r1, r2, r3]);

    // Starting with e1 as seed:
    // Hop 0: e1
    // Hop 1: e2 (via r1)
    // Hop 2: e3 (via r2)
    // Hop 3: e4 (via r3) -> must NOT be included since it is beyond 2 hops!
    const result = traverseGraph(graph, ['ent_base'], 2);

    const visitedIds = result.visitedEntities.map(e => e.entity_id);
    assert.ok(visitedIds.includes('ent_base'));
    assert.ok(visitedIds.includes('ent_chest'));
    assert.ok(visitedIds.includes('ent_mine'));
    assert.equal(visitedIds.includes('ent_deep_cave'), false, 'e4 at hop 3 must not be traversed.');

    assert.equal(result.hopsMap.get('ent_base'), 0);
    assert.equal(result.hopsMap.get('ent_chest'), 1);
    assert.equal(result.hopsMap.get('ent_mine'), 2);
    assert.equal(result.hopsMap.get('ent_deep_cave'), undefined);
  });
});
