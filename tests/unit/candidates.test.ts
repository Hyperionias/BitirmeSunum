/**
 * candidates.test.ts - Hafiza aday sozlesmeleri birim testleri.
 *
 * Bu dosya hafiza aday veri yapilarinin (EntityCandidateData, RelationCandidateData)
 * sozlesmeye uygunlugunu, tip alanlarini ve kanit kimliklerini dogrular.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EntityCandidateData, RelationCandidateData } from '../../src/memory/candidates.js';

describe('Memory Candidate Contracts', () => {
  // Varlik ve iliski adaylarinin veri sozlesmesine uygun olustugunu test eder.
  it('varlık ve ilişki adayı veri sözleşmelerini doğru oluşturur', () => {
    // Ornek varlik adayi verisi: konum ve dayanak kaniti icerir.
    const entityData: EntityCandidateData = {
      entity_id: 'ent_oak_1',
      type: 'resource',
      name: 'Meşe Ağacı',
      world_id: 'world_main',
      dimension: 'overworld',
      position: { x: 10, y: 64, z: 20 },
      evidence_ids: ['evt_obs_1'],
    };

    // Ornek iliski adayi verisi: iki varlik arasindaki yakinlik bagini kurar.
    const relationData: RelationCandidateData = {
      relation_id: 'rel_1',
      from_entity_id: 'ent_oak_1',
      to_entity_id: 'ent_chest_1',
      type: 'near',
      valid: true,
      evidence_ids: ['evt_obs_2'],
    };

    // Sozlesme alanlarinin ve kanit listelerinin gecerliligini dogrula.
    assert.equal(entityData.type, 'resource');
    assert.equal(relationData.type, 'near');
    assert.equal(relationData.valid, true);
    assert.ok(entityData.evidence_ids.length > 0);
  });
});
