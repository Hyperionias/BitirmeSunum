/**
 * Module keeping recent conversation messages in a bounded list.
 *
 * Stores player and bot messages in chronological order; keeps at most maxCount
 * entries and produces formatted text for prompts. Provides the "recent
 * messages" source for the M0 method.
 *
 * Input: message text or ConversationEntry; upper bound from configuration.
 * Output: recent message texts, entries and IDs.
 * Role: builds the conversation context of M0 memory.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig, ExperimentConfig } from '../config/schema.js';
import type { EventId, Position } from '../domain/types.js';

// Record of a single conversation message.
export interface ConversationEntry {
  readonly event_id: EventId;
  readonly sender: 'player' | 'bot';
  readonly text: string;
  readonly timestamp: string; // ISO 8601 with timezone
  readonly position?: Position | undefined;
}

// Holds recent conversation messages with bounded capacity.
export class RecentMessages {
  private readonly entries: ConversationEntry[] = [];
  private readonly maxCount: number;

  // Resolves the limit from a number, AppConfig or ExperimentConfig; default 6.
  constructor(config?: AppConfig | ExperimentConfig | number) {
    if (typeof config === 'number') {
      this.maxCount = config;
    } else if (config && 'memory_comparison' in config) {
      this.maxCount = config.memory_comparison.recent_messages;
    } else {
      this.maxCount = 6;
    }
  }

  // Adds a new message; drops the oldest entry when the limit is exceeded.
  addMessage(
    textOrEntry: string | { sender: 'player' | 'bot'; text: string; timestamp?: string | undefined; position?: Position | undefined },
    sender: 'player' | 'bot' = 'player',
  ): ConversationEntry {
    // Default timestamp.
    const nowIso = new Date().toISOString();
    let entry: ConversationEntry;

    // Distinguishes plain text from a prepared entry.
    if (typeof textOrEntry === 'string') {
      entry = {
        event_id: `evt_${randomUUID()}`,
        sender,
        text: textOrEntry.trim(),
        timestamp: nowIso,
      };
    } else {
      entry = {
        event_id: `evt_${randomUUID()}`,
        sender: textOrEntry.sender,
        text: textOrEntry.text.trim(),
        timestamp: textOrEntry.timestamp ?? nowIso,
        ...(textOrEntry.position ? { position: textOrEntry.position } : {}),
      };
    }

    // Removes the oldest message when capacity is full.
    if (this.entries.length >= this.maxCount) {
      this.entries.shift();
    }
    this.entries.push(entry);
    return entry;
  }

  // Returns only the texts in order.
  getRecentMessages(): readonly string[] {
    return this.entries.map(e => e.text);
  }

  // Returns a copy of the entries (prevents external mutation).
  getEntries(): readonly ConversationEntry[] {
    return [...this.entries];
  }

  // Returns the event IDs of the entries.
  getMessageIds(): readonly EventId[] {
    return this.entries.map(e => e.event_id);
  }

  // Returns the last entry; undefined if empty.
  getLastMessage(): ConversationEntry | undefined {
    return this.entries[this.entries.length - 1];
  }

  // Number of stored messages.
  count(): number {
    return this.entries.length;
  }

  // Clears all entries.
  clear(): void {
    this.entries.length = 0;
  }

  // Converts entries into "[SENDER]: text" lines for the prompt.
  formatForPrompt(): string {
    if (this.entries.length === 0) {
      return 'No recent conversation history.';
    }
    return this.entries
      .map(e => `[${e.sender.toUpperCase()}]: ${e.text}`)
      .join('\n');
  }
}
