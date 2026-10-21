/**
 * retrieval.test.ts - M0, M1 ve M2 hafiza getirme mekanizmalari birim testleri.
 *
 * Bu dosya src/memory/retrieval/ altindaki getirme yontemlerini test eder:
 *   - budget.ts (packWithinBudget): Token butcesi sinirlandirmasi (varsayilan 700 token).
 *   - m0.ts (buildM0RetrievalContext): Yalnizca bot durumu ve son iletileri iceren sifir hafiza modu.
 *   - m1-vector.ts (retrieveM1Entities): Vektor benzerligiyle dogrulanmis varlik arama.
 *   - m2-graph.ts (retrieveM2Graph): Vektor tohumlarindan baslayip 2 adim iliski tarayan kanitli graf arama.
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
  // Testler icin ornek varliklar ve iliskiler.
  const e1: Entity = {
    entity_id: 'ent_oak',
    type: 'resource',
    name: 'Meşe Korusu',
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
    name: 'Odun Sandığı',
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
    // Belirlenen token butcesini asan ogelerin sinirda kesildigini dogrular.
    it('700 token sınırını aşan kayıtları sınırda keser', () => {
      const items = Array.from({ length: 50 }, (_, i) => `Bu çok uzun bir kayıt metnidir ve bütçeyi doldurmalıdır. Kayıt #${i}`);
      const packed = packWithinBudget(items, x => x, 100);

      assert.ok(packed.totalTokens <= 100);
      assert.equal(packed.exceeded, true);
      assert.ok(packed.items.length < items.length);
    });
  });

  describe('M0 Retriever', () => {
    // M0 modunda kalici kayitlarin getirilmedigini, yalnizca durum ve iletilerin dondugunu test eder.
    it('kalıcı kayıt okumaz, yalnızca bot durumu ve son konuşma mesajlarını döner', () => {
      const botState = { world_id: 'w1', dimension: 'overworld', position: { x: 0, y: 64, z: 0 } };
      const messages = ['Merhaba bot', 'Odun toplayalım'];
      const ctx = buildM0RetrievalContext(botState, messages);

      assert.deepEqual(ctx.recentMessages, messages);
      assert.ok(ctx.formattedRecentPrompt.includes('Odun toplayalım'));
    });
  });

  describe('M1 Vector Retriever', () => {
    // Vektor benzerligine gore en yuksek skorlu varliklarin sirayla getirildigini dogrular.
    it('vektör benzerliğine göre sıralar ve kanıt kimliklerini korur', () => {
      // e1 sorgu vektorune cok benzer (ayni yon), e2 ise diktir.
      const queryEmb = new Float32Array([1, 0, 0]);
      const emb1 = new Float32Array([0.9, 0.1, 0]);
      const emb2 = new Float32Array([0.1, 0.9, 0]);

      const embeddings = new Map<string, Float32Array>([
        ['ent_oak', emb1],
        ['ent_chest', emb2],
      ]);

      const result = retrieveM1Entities(queryEmb, [e2, e1], embeddings, 700);

      // e1 daha yuksek benzerlikte oldugu icin ilk sirada yer almalidir.
      assert.equal(result.retrievedEntities[0]?.entity_id, 'ent_oak');
      assert.ok(result.evidenceIds.includes('evt_1'));
      assert.ok(result.totalTokens <= 700);
    });
  });

  describe('M2 Graph Retriever', () => {
    // M1 tohum varligindan baslayip graf uzerinden 2 adim komsularin ve kanitlarin getirildigini test eder.
    it('M1 seed varlıklarından başlayarak 2 adım komşuları ve ilişkileri getirir', () => {
      const queryEmb = new Float32Array([1, 0, 0]);
      const emb1 = new Float32Array([1, 0, 0]); // e1 sorgu ile eslesir.
      const emb2 = new Float32Array([0, 1, 0]); // e2 sorgu ile eslesmez ama e1'e baglidir.

      const embeddings = new Map<string, Float32Array>([
        ['ent_oak', emb1],
        ['ent_chest', emb2],
      ]);

      const graph = new GraphStore([e1, e2], [r1]);

      const result = retrieveM2Graph(queryEmb, graph, embeddings, 1, 2, 700);

      // e1 seed varlik olarak secilmelidir.
      assert.equal(result.seedEntities.length, 1);
      assert.equal(result.seedEntities[0]?.entity_id, 'ent_oak');

      // Graf uzerinden e2 varligi ve r1 iliskisi taranmalidir.
      const graphEntityIds = result.graphEntities.map(e => e.entity_id);
      assert.ok(graphEntityIds.includes('ent_oak'));
      assert.ok(graphEntityIds.includes('ent_chest'));

      assert.equal(result.traversedRelations.length, 1);
      assert.equal(result.traversedRelations[0]?.relation_id, 'rel_1');

      // Tum dayanak kanit kimlikleri eksiksiz toplanmalidir.
      assert.ok(result.evidenceIds.includes('evt_1'));
      assert.ok(result.evidenceIds.includes('evt_2'));
      assert.ok(result.evidenceIds.includes('evt_rel_1'));

      assert.ok(result.totalTokens <= 700);
      assert.ok(result.formattedPrompt.includes('KANITLI GRAF İLİŞKİLERİ'));
    });
  });
});
