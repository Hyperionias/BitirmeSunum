/**
 * updates.test.ts - Kalici hafiza depolama ve guncelleme birim testleri.
 *
 * Bu dosya src/memory/updates.ts modulunun MemoryStoreManager sinifini test eder:
 *   - Onaylanmamis adaylarin kalici depoya yazilmasinin engellenmesi,
 *   - Onayli adaylarin atomik olarak entities.json ve candidates.jsonl dosyalarina yazilmasi,
 *   - Guncel anlik goruntu (snapshot) yuklemesinin dogrulanmasi.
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
  // Onay durumu pending olan adaylarin kalici hafizaya yazilmasini engeller.
  it('onaylanmamış adayı kalıcı hafızaya kaydetmeyi reddeder', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mem-test-'));
    try {
      const store = new MemoryStoreManager(tempDir);
      const pendingCand: MemoryCandidate = {
        schema_version: '1.0',
        candidate_id: `cand_${randomUUID()}`,
        created_from_event_ids: [`evt_${randomUUID()}`],
        candidate_type: 'resource_location',
        summary: 'Onaysız elmas',
        features: {} as any,
        policy_action: 'ask_confirmation',
        status: 'pending',
      };

      // Onaysiz aday yazilmak istendiginde hata firlatmalidir.
      await assert.rejects(
        async () => store.commitApprovedCandidate(pendingCand),
        /Onaylanmamış hafıza adayı/,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  // Onaylanmis adayin atomik JSON yazimiyla depoya eklendigini ve snapshot ile okunabildigini test eder.
  it('onaylı adayı doğrulanmış entities.json içine atomik yazar ve snapshot yükler', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mem-test-'));
    try {
      const store = new MemoryStoreManager(tempDir);
      const approvedCand: MemoryCandidate = {
        schema_version: '1.0',
        candidate_id: `cand_${randomUUID()}`,
        created_from_event_ids: [`evt_${randomUUID()}`],
        candidate_type: 'chest_location',
        summary: 'Ana depo sandığı',
        features: {} as any,
        policy_action: 'direct_approve',
        status: 'approved',
        position: { x: 12, y: 64, z: -5 },
        proposed_entity: {
          type: 'chest',
          name: 'Ana depo sandığı',
          world_id: 'world_main',
          dimension: 'overworld',
          position: { x: 12, y: 64, z: -5 },
        },
      };

      const result = await store.commitApprovedCandidate(approvedCand);
      assert.ok(result.entity.entity_id.startsWith('ent_'));
      assert.equal(result.entity.name, 'Ana depo sandığı');
      assert.equal(result.entity.type, 'chest');

      // Dogrulanmis snapshot dosyasindan oku.
      const snapshot = await store.loadSnapshot();
      assert.equal(snapshot.entities.length, 1);
      assert.equal(snapshot.entities[0]?.entity_id, result.entity.entity_id);

      // candidates.jsonl icine eklenmis mi kontrol et.
      const candidates = await store.readAllCandidates();
      assert.equal(candidates.length, 1);
      assert.equal(candidates[0]?.candidate_id, approvedCand.candidate_id);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
