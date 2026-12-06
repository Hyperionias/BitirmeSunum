/**
 * retrieval.test.ts - M0, M1 and M2 memory retrieval unit tests.
 *
 * This file tests the retrieval methods under src/memory/retrieval/:
 *   - budget.ts (packWithinBudget): token budget limiting (default 700 tokens).
 *   - m0.ts (buildM0RetrievalContext): zero-memory mode with only bot state and recent messages.
 *   - m1-vector.ts (retrieveM1Entities): verified entity search by vector similarity.
 *   - m2-graph.ts (retrieveM2Graph): evidence-backed graph search scanning 2 relation hops from vector seeds.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, Relation } from '../../src/domain/types.js';
import { packWithinBudget, estimateTokens } from '../../src/memory/retrieval/budget.js';
import { buildM0RetrievalContext } from '../../src/memory/retrieval/m0.js';
import { retrieveM1Entities, cosineSimilarity } from '../../src/memory/retrieval/m1-vector.js';
import { retrieveM2Graph } from '../../src/memory/retrieval/m2-graph.js';
import { GraphStore } from '../../src/memory/graph/graph-store.js';

describe('Retrieval Tests (M0, M1, M2)', () => {
  // Sample entities and relations for the tests.
  const e1: Entity = {
    entity_id: 'ent_oak',
    type: 'resource',
    name: 'Oak Grove',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 10, y: 64, z: 10 },
    evidence_ids: ['evt_1'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:00:00Z',
  };

  const e2: Entity = {
    entity_id: 'ent_chest',
    type: 'chest',
    name: 'Wood Chest',
    world_id: 'w1',
    dimension: 'overworld',
    position: { x: 15, y: 64, z: 10 },
    evidence_ids: ['evt_2'],
    source: 'bot_observation',
    observed_at: '2026-10-20T12:01:00Z',
  };

  const r1: Relation = {
    relation_id: 'rel_1',
    from_entity_id: 'ent_oak',
    to_entity_id: 'ent_chest',
    type: 'deposit_point',
    valid: true,
    evidence_ids: ['evt_rel_1'],
    source: 'player_statement',
    observed_at: '2026-10-20T12:02:00Z',
  };

  describe('Budget Packer', () => {
    // Verifies that items exceeding the token budget are cut at the limit.
    it('cuts records exceeding the 700-token limit at the boundary', () => {
      const items = Array.from({ length: 50 }, (_, i) => `This is a very long record text and it should fill the budget. Record #${i}`);
      const packed = packWithinBudget(items, x => x, 100);

      assert.ok(packed.totalTokens <= 100);
      assert.equal(packed.exceeded, true);
      assert.ok(packed.items.length < items.length);
    });
  });

  describe('M0 Retriever', () => {
    // Tests that M0 retrieves no persistent records, only state and messages.
    it('reads no persistent records, returns only bot state and recent conversation messages', () => {
      const botState = { world_id: 'w1', dimension: 'overworld', position: { x: 0, y: 64, z: 0 } };
      const messages = ['Hello bot', 'Let us collect wood'];
      const ctx = buildM0RetrievalContext(botState, messages);

      assert.deepEqual(ctx.recentMessages, messages);
      assert.ok(ctx.formattedRecentPrompt.includes('Let us collect wood'));
    });
  });

  describe('M1 Vector Retriever', () => {
    // Verifies that the highest-scoring entities by vector similarity are returned in order.
    it('sorts by vector similarity and preserves evidence ids', () => {
      // e1 is very similar to the query vector (same direction), e2 is orthogonal.
      const queryEmb = new Float32Array([1, 0, 0]);
      const emb1 = new Float32Array([0.9, 0.1, 0]);
      const emb2 = new Float32Array([0.1, 0.9, 0]);

      const embeddings = new Map<string, Float32Array>([
        ['ent_oak', emb1],
        ['ent_chest', emb2],
      ]);

      const result = retrieveM1Entities(queryEmb, [e2, e1], embeddings, 700);

      // e1 must come first because it has higher similarity.
      assert.equal(result.retrievedEntities[0]?.entity_id, 'ent_oak');
      assert.ok(result.evidenceIds.includes('evt_1'));
      assert.ok(result.totalTokens <= 700);
    });
  });

  describe('M2 Graph Retriever', () => {
    // Tests that 2-hop neighbors and evidence are retrieved over the graph starting from the M1 seed.
    it('retrieves 2-hop neighbors and relations starting from M1 seed entities', () => {
      const queryEmb = new Float32Array([1, 0, 0]);
      const emb1 = new Float32Array([1, 0, 0]); // e1 matches the query.
      const emb2 = new Float32Array([0, 1, 0]); // e2 does not match the query but is linked to e1.

      const embeddings = new Map<string, Float32Array>([
        ['ent_oak', emb1],
        ['ent_chest', emb2],
      ]);

      const graph = new GraphStore([e1, e2], [r1]);

      const result = retrieveM2Graph(queryEmb, graph, embeddings, 1, 2, 700);

      // e1 must be chosen as the seed entity.
      assert.equal(result.seedEntities.length, 1);
      assert.equal(result.seedEntities[0]?.entity_id, 'ent_oak');

      // Entity e2 and relation r1 must be traversed over the graph.
      const graphEntityIds = result.graphEntities.map(e => e.entity_id);
      assert.ok(graphEntityIds.includes('ent_oak'));
      assert.ok(graphEntityIds.includes('ent_chest'));

      assert.equal(result.traversedRelations.length, 1);
      assert.equal(result.traversedRelations[0]?.relation_id, 'rel_1');

      // All supporting evidence ids must be collected.
      assert.ok(result.evidenceIds.includes('evt_1'));
      assert.ok(result.evidenceIds.includes('evt_2'));
      assert.ok(result.evidenceIds.includes('evt_rel_1'));

      assert.ok(result.totalTokens <= 700);
      assert.ok(result.formattedPrompt.includes('EVIDENCE-BACKED GRAPH RELATIONS'));
    });
  });
});
