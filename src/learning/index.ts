// =============================================================================
// index.ts
// -----------------------------------------------------------------------------
// This module is the public export surface of the learning package.
// Inputs/Outputs: no logic of its own; re-exports the other modules.
// Role in the project: lets submodules be used from a single entry point.
// =============================================================================

export * from './features.js';
export * from './simulated-player.js';
export * from './fixed-policy.js';
export * from './contextual-bandit.js';
export * from './linear-bandit.js';
export * from './datasets.js';
export * from './train.js';
export * from './inference.js';
