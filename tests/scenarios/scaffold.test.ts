// Reproducibility test of the startup configuration and the experiment plan.
// Input: configuration loading with the MEMORY_MODE env variable and the policy.json file.
// Output: verifies that two loads with the same input are equal and that a 36-run plan is produced.
// Role: verifies that the experiment is reproducible and that policy.json is not
//      changed during the test.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from '../../src/config/load.js';

// Not a gameplay experiment: reproducibility check of startup and the experiment plan with the same input.
// Checks that configuration and the experiment plan are reproducible with the same input.
test('Reproducible startup, 36-run plan and separate policy experiment', async () => {
  const policyPath = join(projectRoot, 'data/memory/policy.json');
  // Store the policy file content before the test.
  const policyBefore = await readFile(policyPath, 'utf8');
  const first = await loadConfiguration({ MEMORY_MODE: 'M1' });
  const second = await loadConfiguration({ MEMORY_MODE: 'M1' });
  // The same input must produce the same configuration.
  assert.deepEqual(first, second);
  const comparison = first.experiments.memory_comparison;
  // A 36-run plan is built from scenario x method x repetition.
  const plan = comparison.scenarios.flatMap(scenario => comparison.methods.flatMap(method =>
    Array.from({ length: comparison.repetitions }, (_, index) => `${scenario}-${method}-${index + 1}`),
  ));
  // Count the plan uniquely; verify the expected 36 runs.
  assert.equal(new Set(plan).size, 36);
  assert.equal(first.experiments.feedback_comparison.separate_from_memory_comparison, true);
  // policy.json must be unchanged at the end of the test.
  assert.equal(await readFile(policyPath, 'utf8'), policyBefore);
});
