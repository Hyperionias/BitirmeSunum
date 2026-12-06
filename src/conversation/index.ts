/**
 * Barrel file exposing the conversation modules from a single entry point.
 *
 * Re-exports recent-messages, candidate-extractor and confirmation so the
 * rest of the project can access them with a single import.
 *
 * Input: none. Output: submodule exports.
 * Role: public interface of the conversation layer.
 */
export * from './recent-messages.js';
// Submodule re-exports.
export * from './candidate-extractor.js';
// Confirmation flow module export.
export * from './confirmation.js';
