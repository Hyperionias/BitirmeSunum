/**
 * candidates.test.ts - Memory candidate contract unit tests.
 *
 * This file verifies that memory candidate data structures (EntityCandidateData, RelationCandidateData)
 * conform to the contract, including type fields and evidence ids.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EntityCandidateData, RelationCandidateData } from '../../src/memory/candidates.js';

describe('Memory Candidate Contracts', () => {
  // Tests that entity and relation candidates conform to the data contract.
  it('builds entity and relation candidate data contracts correctly', () => {
    // Sample entity candidate data: includes position and evidence.
    const entityData: EntityCandidateData = {
      entity_id: 'ent_oak_1',
      type: 'resource',
      name: 'Oak Tree',
      world_id: 'world_main',
      dimension: 'overworld',
      position: { x: 10, y: 64, z: 20 },
      evidence_ids: ['evt_obs_1'],
    };

    // Sample relation candidate data: builds a proximity link between two entities.
    const relationData: RelationCandidateData = {
      relation_id: 'rel_1',
      from_entity_id: 'ent_oak_1',
      to_entity_id: 'ent_chest_1',
      type: 'near',
      valid: true,
      evidence_ids: ['evt_obs_2'],
    };

    // Verify the contract fields and evidence lists.
    assert.equal(entityData.type, 'resource');
    assert.equal(relationData.type, 'near');
    assert.equal(relationData.valid, true);
    assert.ok(entityData.evidence_ids.length > 0);
  });
});
