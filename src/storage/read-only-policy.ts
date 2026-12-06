// Storage manager for policy.json that complies with the read-only policy.
// Input: policy file path and policy state of type BanditPolicyState.
// Output: loadPolicy reads the current policy; savePolicy writes atomically only in
//        training mode and only if the on-disk policy is not frozen. Writing an unfrozen
//        policy one last time with frozen: true is a legitimate lifecycle transition.
// Role: prevents test and inference modes from modifying policy.json.

import { readJsonFile, writeAtomicJson } from './atomic-json.js';

// Read-only fields representing the persistent state of the memory bandit policy.
export interface BanditPolicyState {
  readonly schema_version: '1.0';
  readonly policy_version: string;
  readonly algorithm: string;
  readonly selection: string;
  readonly random_seed: number;
  readonly trained: boolean;
  readonly frozen: boolean;
  readonly trained_at: string | null;
  readonly training_examples: number;
  readonly development_examples: number;
  readonly reward_table_version: string;
  readonly contexts: Record<string, unknown>;
}

// Custom error class thrown when policy access rules are violated.
export class PolicyAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyAccessError';
  }
}

// Policy access mode: training can write; inference and test are read-only.
export type PolicyAccessMode = 'training' | 'inference' | 'test';

// Storage manager that reads and writes policy.json according to the rules.
export class PolicyStorageManager {
  constructor(private readonly policyFilePath: string) {}

  // Reads the policy from disk; throws a read error if the file is missing.
  async loadPolicy(): Promise<BanditPolicyState> {
    return readJsonFile<BanditPolicyState>(this.policyFilePath);
  }

  async savePolicy(policy: BanditPolicyState, mode: PolicyAccessMode): Promise<void> {
    // Write attempts outside training mode are rejected.
    if (mode !== 'training') {
      throw new PolicyAccessError(
        `policy.json is read-only. The policy cannot be updated in "${mode}" mode. Only the training command can write it.`,
      );
    }

    // A frozen policy on disk cannot be modified even in training mode.
    // The new policy having frozen: true is the training finalization transition
    // (unfrozen/missing -> frozen) and is allowed.
    const current = await this.loadPolicy().catch(() => null);
    if (current?.frozen) {
      throw new PolicyAccessError(
        'A frozen policy (frozen: true) cannot be modified during testing or training.',
      );
    }
    // A policy being frozen must have been trained.
    if (policy.frozen && !policy.trained) {
      throw new PolicyAccessError('An untrained policy cannot be frozen (trained: false).');
    }

    // Writes that follow the rules are done atomically.
    await writeAtomicJson(this.policyFilePath, policy);
  }
}
