/**
 * storage.test.ts - Storage helpers and policy access control unit tests.
 *
 * This file tests the modules under src/storage/:
 *   - append-jsonl.ts (appendJsonlRecord, readJsonlRecords): line-by-line append-only JSONL writing and reading.
 *   - atomic-json.ts (writeAtomicJson, readJsonFile): atomic JSON writing via temp file and safe reading.
 *   - read-only-policy.ts (PolicyStorageManager): the policy stays read-only during test/inference,
 *     and a frozen policy cannot be changed even during training.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { appendJsonlRecord, readJsonlRecords } from '../../src/storage/append-jsonl.js';
import { readJsonFile, writeAtomicJson } from '../../src/storage/atomic-json.js';
import { PolicyStorageManager, PolicyAccessError, type BanditPolicyState } from '../../src/storage/read-only-policy.js';

// Verifies that appendJsonlRecord appends records line by line and reads them in order.
test('appendJsonlRecord: appends line by line and reads in order', async () => {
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

// Tests that writeAtomicJson writes atomically via a temp file and can be read back.
test('writeAtomicJson: writes data atomically and reads it', async () => {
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

// Verifies that PolicyStorageManager enforces the read-only rule and frozen policy protection.
test('PolicyStorageManager: enforces read-only and freezing rules', async () => {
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

    // 1. Reading must succeed.
    const loaded = await manager.loadPolicy();
    assert.equal(loaded.policy_version, '0.1.0');

    // 2. Writing must be blocked during inference and test.
    await assert.rejects(
      async () => manager.savePolicy(loaded, 'inference'),
      PolicyAccessError,
    );
    await assert.rejects(
      async () => manager.savePolicy(loaded, 'test'),
      PolicyAccessError,
    );

    // 3. Writing must be possible only during training.
    const updated = { ...loaded, trained: true, training_examples: 10 };
    await manager.savePolicy(updated, 'training');
    const reloaded = await manager.loadPolicy();
    assert.equal(reloaded.trained, true);
    assert.equal(reloaded.training_examples, 10);

    // 4. The freeze transition at the end of training (unfrozen -> frozen) must be allowed.
    const frozenPolicy = { ...reloaded, frozen: true };
    await manager.savePolicy(frozenPolicy, 'training');
    assert.equal((await manager.loadPolicy()).frozen, true);

    // 5. A policy frozen on disk must not be updated even by training.
    await assert.rejects(
      async () => manager.savePolicy({ ...frozenPolicy, training_examples: 99 }, 'training'),
      PolicyAccessError,
    );
    await assert.rejects(
      async () => manager.savePolicy({ ...frozenPolicy, frozen: false }, 'training'),
      PolicyAccessError,
    );

    // 6. An untrained policy must not be freezable.
    await rm(tempFile, { force: true });
    await assert.rejects(
      async () => manager.savePolicy({ ...loaded, trained: false, frozen: true }, 'training'),
      PolicyAccessError,
    );
  } finally {
    await rm(tempFile, { force: true });
  }
});
