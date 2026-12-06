/**
 * updates.test.ts - Persistent memory storage and update unit tests.
 *
 * This file tests the MemoryStoreManager class of src/memory/updates.ts:
 *   - preventing unapproved candidates from being written to the persistent store,
 *   - atomic writing of approved candidates to entities.json and candidates.jsonl,
 *   - verifying the current snapshot load.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { MemoryCandidate } from '../../src/domain/types.js';
import { MemoryStoreManager } from '../../src/memory/updates.js';

describe('MemoryStoreManager Tests', () => {
  // Prevents candidates with pending approval status from being written to persistent memory.
  it('refuses to save an unapproved candidate to persistent memory', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mem-test-'));
    try {
      const store = new MemoryStoreManager(tempDir);
      const pendingCand: MemoryCandidate = {
        schema_version: '1.0',
        candidate_id: `cand_${randomUUID()}`,
        created_from_event_ids: [`evt_${randomUUID()}`],
        candidate_type: 'resource_location',
        summary: 'Unapproved diamond',
        features: {} as any,
        policy_action: 'ask_confirmation',
        status: 'pending',
      };

      // Writing an unapproved candidate must throw.
      await assert.rejects(
        async () => store.commitApprovedCandidate(pendingCand),
        /Unapproved memory candidate/,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  // Tests that an approved candidate is added via atomic JSON write and readable from the snapshot.
  it('atomically writes an approved candidate into verified entities.json and loads the snapshot', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mem-test-'));
    try {
      const store = new MemoryStoreManager(tempDir);
      const approvedCand: MemoryCandidate = {
        schema_version: '1.0',
        candidate_id: `cand_${randomUUID()}`,
        created_from_event_ids: [`evt_${randomUUID()}`],
        candidate_type: 'chest_location',
        summary: 'Main storage chest',
        features: {} as any,
        policy_action: 'direct_approve',
        status: 'approved',
        position: { x: 12, y: 64, z: -5 },
        proposed_entity: {
          type: 'chest',
          name: 'Main storage chest',
          world_id: 'world_main',
          dimension: 'overworld',
          position: { x: 12, y: 64, z: -5 },
        },
      };

      const result = await store.commitApprovedCandidate(approvedCand);
      assert.ok(result.entity.entity_id.startsWith('ent_'));
      assert.equal(result.entity.name, 'Main storage chest');
      assert.equal(result.entity.type, 'chest');

      // Read from the verified snapshot file.
      const snapshot = await store.loadSnapshot();
      assert.equal(snapshot.entities.length, 1);
      assert.equal(snapshot.entities[0]?.entity_id, result.entity.entity_id);

      // Check that it was appended to candidates.jsonl.
      const candidates = await store.readAllCandidates();
      assert.equal(candidates.length, 1);
      assert.equal(candidates[0]?.candidate_id, approvedCand.candidate_id);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
