/**
 * M0 memory retrieval context (current state and recent messages only).
 *
 * Without using persistent memory, this module compiles the bot's current state and
 * recent conversation messages into an M0Context for the language model.
 *
 * Input: bot state (world, dimension, position) and recent messages.
 * Output: M0Context (botState, recentMessages, formattedRecentPrompt).
 * Role in the project: the memoryless baseline method of the experiment.
 */
import type { RecentMessages } from '../../conversation/recent-messages.js';
import type { Position } from '../../domain/types.js';

/**
 * Context compiled for the M0 method: bot state and joined recent messages.
 */
export interface M0Context {
  readonly botState: {
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
  };
  readonly recentMessages: readonly string[];
  readonly formattedRecentPrompt: string;
}

/**
 * Builds the M0 text context from the bot state and recent messages.
 */
export function buildM0RetrievalContext(
  botState: { world_id: string; dimension: string; position: Position },
  recentMessages: RecentMessages | readonly string[],
): M0Context {
  let messages: readonly string[];
  let formatted: string;

  // If the input is a plain array, join each message into one text with a [MESSAGE] prefix.
  if (Array.isArray(recentMessages)) {
    messages = recentMessages;
    formatted = messages.map(m => `[MESSAGE]: ${m}`).join('\n');
  // If the input is a RecentMessages object, use its own formatting methods.
  } else {
    messages = (recentMessages as RecentMessages).getRecentMessages();
    formatted = (recentMessages as RecentMessages).formatForPrompt();
  }

  return {
    botState,
    recentMessages: messages,
    formattedRecentPrompt: formatted,
  };
}
