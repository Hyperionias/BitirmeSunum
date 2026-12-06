/**
 * Public interface (barrel) file of the memory module.
 *
 * This file exposes the memory package's submodules from a single point:
 * candidates, validation, updates, graph store, graph traversal and M0-M1-M2
 * retrieval methods. Consumers import from this module to access the whole memory
 * API.
 *
 * Input: none; only re-exports.
 * Output: all public types and functions of the submodules.
 * Role in the project: single entry point of the memory subsystem.
 */
export * from './candidates.js';
// Exposes candidate extraction and validation components.
export * from './validation.js';
export * from './updates.js';
// Exposes graph-based and vector-based retrieval methods.
export * from './graph/graph-store.js';
export * from './graph/traversal.js';
export * from './retrieval/budget.js';
export * from './retrieval/m0.js';
export * from './retrieval/m1-vector.js';
export * from './retrieval/m2-graph.js';
