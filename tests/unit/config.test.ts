/**
 * config.test.ts - Configuration and schema validation unit tests.
 *
 * This file checks that application and experiment configuration schemas (AppConfig, ExperimentConfig)
 * reject invalid ports, invalid memory modes and experiment rule violations
 * successfully.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfiguration } from '../../src/config/load.js';
import { experimentConfigSchema } from '../../src/config/schema.js';

// Invalid port numbers (out of range or non-numeric) and invalid memory modes are rejected.
test('Invalid port and memory method are rejected', async () => {
  // A port number above 65535 is invalid.
  await assert.rejects(loadConfiguration({ MINECRAFT_PORT: '65536' }));
  // A non-numeric port value is invalid.
  await assert.rejects(loadConfiguration({ MINECRAFT_PORT: 'command' }));
  // Memory modes other than M0, M1 or M2 (e.g. M3) are rejected.
  await assert.rejects(loadConfiguration({ MEMORY_MODE: 'M3' }));
});

// Configuration violating scientific experiment limits (max_hops <= 2, no training during test) is rejected.
test('Configuration violating experiment rules is rejected', async () => {
  const { experiments } = await loadConfiguration({});
  const invalid = structuredClone(experiments);
  // Graph hop count may be at most 2; 3 hops violates the rule.
  Object.assign(invalid.memory_comparison.graph, { max_hops: 3 });
  assert.equal(experimentConfigSchema.safeParse(invalid).success, false);

  // Updating the policy during the test breaks experiment safety.
  const trainingDuringTest = structuredClone(experiments);
  Object.assign(trainingDuringTest.feedback_comparison, { update_policy_during_test: true });
  assert.equal(experimentConfigSchema.safeParse(trainingDuringTest).success, false);
});
