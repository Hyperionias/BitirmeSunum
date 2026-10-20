import assert from 'node:assert/strict';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { appendJsonlRecord, readJsonlRecords } from '../../src/storage/append-jsonl.js';
import { readJsonFile, writeAtomicJson } from '../../src/storage/atomic-json.js';
import { PolicyStorageManager, PolicyAccessError, type BanditPolicyState } from '../../src/storage/read-only-policy.js';

test('appendJsonlRecord: satır satır ekler ve sırayla okur', async () => {
  const tempFile = join(tmpdir(), `test_${randomUUID()}.jsonl`);
  try {
    await appendJsonlRecord(tempFile, { id: 1, name: 'first' });
    await appendJsonlRecord(tempFile, { id: 2, name: 'second' });

    const records = await readJsonlRecords<{ id: number; name: string }>(tempFile);
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], { id: 1, name: 'first' });
    assert.deepEqual(records[1], { id: 2, name: 'second' });
  } finally {
    await rm(tempFile, { force: true });
  }
});

test('writeAtomicJson: veriyi atomik yazar ve okur', async () => {
  const tempFile = join(tmpdir(), `test_${randomUUID()}.json`);
  try {
    await writeAtomicJson(tempFile, { status: 'ok', count: 42 });
    const data = await readJsonFile<{ status: string; count: number }>(tempFile);
    assert.equal(data.status, 'ok');
    assert.equal(data.count, 42);
  } finally {
    await rm(tempFile, { force: true });
  }
});

test('PolicyStorageManager: salt okunurluk kuralını ve dondurmayı uygular', async () => {
  const tempFile = join(tmpdir(), `policy_${randomUUID()}.json`);
  const initialPolicy: BanditPolicyState = {
    schema_version: '1.0',
    policy_version: '0.1.0',
    algorithm: 'tabular',
    selection: 'greedy',
    random_seed: 22011645,
    trained: false,
    frozen: false,
    trained_at: null,
    training_examples: 0,
    development_examples: 0,
    reward_table_version: '0.1.0',
    contexts: {},
  };

  try {
    await writeAtomicJson(tempFile, initialPolicy);
    const manager = new PolicyStorageManager(tempFile);

    // 1. Okuma başarılı olmalı
    const loaded = await manager.loadPolicy();
    assert.equal(loaded.policy_version, '0.1.0');

    // 2. Çıkarım (inference) ve test sırasında yazma engellenmeli
    await assert.rejects(
      async () => manager.savePolicy(loaded, 'inference'),
      PolicyAccessError,
    );
    await assert.rejects(
      async () => manager.savePolicy(loaded, 'test'),
      PolicyAccessError,
    );

    // 3. Yalnızca eğitim sırasında yazılabilmeli
    const updated = { ...loaded, trained: true, training_examples: 10 };
    await manager.savePolicy(updated, 'training');
    const reloaded = await manager.loadPolicy();
    assert.equal(reloaded.trained, true);
    assert.equal(reloaded.training_examples, 10);

    // 4. Dondurulmuş politika eğitim tarafından dahi güncellenememeli
    const frozenPolicy = { ...reloaded, frozen: true };
    await assert.rejects(
      async () => manager.savePolicy(frozenPolicy, 'training'),
      PolicyAccessError,
    );
  } finally {
    await rm(tempFile, { force: true });
  }
});
