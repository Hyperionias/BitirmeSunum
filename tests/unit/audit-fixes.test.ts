/**
 * audit-fixes.test.ts
 *
 * Regression tests for findings of the architecture audit report:
 * memory write lock (2.4), skill timer cleanup (3.1), confirmation TTL and
 * command hijacking (3.2), shared direct approval phrases (3.5), loading of agent
 * resources (3.4), atomic write .tmp cleanup (4.5) and coordinate leak
 * matching (4.4).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtemp, readdir, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AppConfig } from '../../src/config/schema.js';
import { loadAgentResources } from '../../src/config/load.js';
import { BotLifecycleManager } from '../../src/bot/lifecycle.js';
import { ConfirmationManager } from '../../src/conversation/confirmation.js';
import { extractMemoryCandidate } from '../../src/conversation/candidate-extractor.js';
import { DIRECT_APPROVAL_PHRASES } from '../../src/domain/types.js';
import type { MemoryCandidate } from '../../src/domain/types.js';
import { containsCoordinateTriple } from '../../src/experiments/evaluator.js';
import { isDirectApproval } from '../../src/learning/features.js';
import { MemoryStoreManager } from '../../src/memory/updates.js';
import { writeAtomicJson } from '../../src/storage/atomic-json.js';

const config: AppConfig = {
  schema_version: '1.0',
  minecraft: { host: 'localhost', port: 25565, bot_username: 'Bot', player_username: 'Hyperion', version: null, auth: 'offline' },
  google_ai: { api_key: null, base_url: 'https://generativelanguage.googleapis.com/v1beta', chat_model: null, embedding_model: null, request_timeout_ms: 1000 },
  observation: { max_distance_blocks: 16, require_line_of_sight: true },
  skills: { timeout_ms: 50, max_replans: 1 },
  memory_mode: 'M2',
  pretest_settings_frozen: false,
};

// Produces a pending candidate for the confirmation tests.
function pendingCandidate(): MemoryCandidate {
  const c = extractMemoryCandidate('there is diamond ore over there', { eventId: 'evt_t1', position: { x: 1, y: 2, z: 3 } });
  assert.ok(c);
  return { ...c, policy_action: 'ask_confirmation', status: 'pending' };
}

describe('2.4 MemoryStoreManager concurrent writes', () => {
  it('concurrent commitApprovedCandidate calls do not lose records', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mem-lock-'));
    try {
      const a = new MemoryStoreManager(dir);
      const b = new MemoryStoreManager(dir);
      const base = { ...pendingCandidate(), status: 'approved' as const };
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          (i % 2 ? a : b).commitApprovedCandidate({ ...base, candidate_id: `cand_${i}` as const }),
        ),
      );
      const snap = await a.loadSnapshot();
      assert.equal(snap.entities.length, 10);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('3.1 BotLifecycleManager timer cleanup', () => {
  it('timeout abort does not fire after disposeSkillContext', async () => {
    const lm = new BotLifecycleManager(config);
    const ctx = lm.createSkillContext(20);
    lm.disposeSkillContext(ctx.signal);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ctx.signal.aborted, false);
  });

  it('dispose of an old context does not clear the new skill timer', async () => {
    const lm = new BotLifecycleManager(config);
    const first = lm.createSkillContext(1000);
    const second = lm.createSkillContext(20);
    lm.disposeSkillContext(first.signal);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(second.signal.aborted, true);
  });
});

describe('3.2 ConfirmationManager TTL and command hijacking', () => {
  it('an expired confirmation request does not hijack a later "ok" message', () => {
    let now = 0;
    const cm = new ConfirmationManager(config, { ttlMs: 60_000, now: () => now });
    cm.requestConfirmation(pendingCandidate());
    now = 30 * 60_000;
    assert.equal(cm.hasPending(), false);
    assert.equal(cm.handlePlayerResponse('Hyperion', 'ok follow me').status, 'ignored');
  });

  it('candidate is dropped after the unresolved turn limit', () => {
    const cm = new ConfirmationManager(config, { maxUnresolvedTurns: 2 });
    cm.requestConfirmation(pendingCandidate());
    assert.equal(cm.handlePlayerResponse('Hyperion', 'collect wood').status, 'pending');
    assert.equal(cm.handlePlayerResponse('Hyperion', 'go to the chest').status, 'pending');
    assert.equal(cm.hasPending(), false);
  });

  it('the actual command attached to a confirmation is returned as residualText', () => {
    const cm = new ConfirmationManager(config);
    cm.requestConfirmation(pendingCandidate());
    const res = cm.handlePlayerResponse('Hyperion', 'Ok follow me');
    assert.equal(res.status, 'approved');
    assert.equal(res.residualText, 'follow me');
  });

  it('residualText stays empty for a bare confirmation', () => {
    const cm = new ConfirmationManager(config);
    cm.requestConfirmation(pendingCandidate());
    assert.equal(cm.handlePlayerResponse('Hyperion', 'yes save please').residualText, undefined);
  });
});

describe('3.4 / 3.5 agent resources and shared approval phrases', () => {
  it('system-prompt.md and memory-policy.json are loaded and validated', async () => {
    const { systemPrompt, memoryPolicy } = await loadAgentResources();
    assert.ok(systemPrompt.length > 100);
    assert.equal(memoryPolicy.algorithm.name, 'tabular_contextual_bandit');
  });

  it('memory-policy.json phrases are identical to the shared constant', async () => {
    const { memoryPolicy } = await loadAgentResources();
    assert.deepEqual([...memoryPolicy.direct_approval_phrases].sort(), [...DIRECT_APPROVAL_PHRASES].sort());
  });

  it('learning module recognizes English direct approval', () => {
    assert.equal(isDirectApproval('remember this place'), true);
    const c = extractMemoryCandidate('remember this place', { eventId: 'evt_x' });
    assert.equal(c?.policy_action, 'direct_approve');
  });
});

describe('4.4 coordinate leak matching', () => {
  const hidden = { x: 10, y: 12, z: -5 };
  it('incidental numbers are not counted as a leak', () => {
    assert.equal(containsCoordinateTriple('I walked 12 blocks, found 10 pieces of wood, -5 degrees', hidden), false);
  });
  it('a consecutive coordinate triple counts as a leak', () => {
    assert.equal(containsCoordinateTriple('ore at (10, 12, -5)', hidden), true);
    assert.equal(containsCoordinateTriple('x: 10 y: 12 z: -5', hidden), true);
  });
});

describe('4.5 atomic write .tmp cleanup', () => {
  it('no temp file remains if rename fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'atomic-'));
    try {
      // Rename fails because the target path is a directory.
      const target = join(dir, 'target.json');
      await mkdir(target);
      await mkdir(join(target, 'child'));
      await assert.rejects(writeAtomicJson(target, { a: 1 }));
      const leftovers = (await readdir(dir)).filter((f) => f.endsWith('.tmp'));
      assert.deepEqual(leftovers, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
