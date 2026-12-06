/**
 * conversation.test.ts - Conversation layer unit tests.
 *
 * This file tests the following modules:
 *   - RecentMessages: keeping, sliding and formatting the last 6 conversation messages for the M0 prompt.
 *   - extractMemoryCandidate: direct approval and candidate detection from conversation text.
 *   - ConfirmationManager: player approve/reject flow, authorization checks and safety rules.
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { AppConfig } from '../../src/config/schema.js';
import { UnauthorizedPlayerError } from '../../src/bot/owner.js';
import {
  RecentMessages,
  extractMemoryCandidate,
  ConfirmationManager,
  DIRECT_APPROVAL_PHRASES,
} from '../../src/conversation/index.js';

// Test configuration object.
const mockConfig: AppConfig = {
  schema_version: '1.0',
  minecraft: {
    host: 'localhost',
    port: 25565,
    bot_username: 'CompanionBot',
    player_username: 'Hyperion',
    version: null,
    auth: 'offline',
  },
  google_ai: {
    api_key: 'test-key',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    chat_model: 'gemini-2.5-flash',
    embedding_model: 'gemini-embedding-2',
    request_timeout_ms: 30000,
  },
  observation: {
    max_distance_blocks: 16,
    require_line_of_sight: true,
  },
  skills: {
    timeout_ms: 300000,
    max_replans: 2,
  },
  memory_mode: 'M0',
  pretest_settings_frozen: false,
};

describe('RecentMessages (Conversation Window)', () => {
  // Tests that old messages beyond the queue size are dropped automatically.
  test('keeps at most 6 messages by default and drops the oldest', () => {
    const rm = new RecentMessages(6);
    for (let i = 1; i <= 8; i++) {
      rm.addMessage(`Message ${i}`);
    }

    assert.equal(rm.count(), 6);
    const messages = rm.getRecentMessages();
    assert.deepEqual(messages, [
      'Message 3',
      'Message 4',
      'Message 5',
      'Message 6',
      'Message 7',
      'Message 8',
    ]);
  });

  // Tests that the sender role (player/bot) and the event prefix (evt_*) are kept correctly.
  test('stores the sender type (player/bot) and event id (evt_*) correctly', () => {
    const rm = new RecentMessages(6);
    const pEntry = rm.addMessage('Let us collect wood.', 'player');
    const bEntry = rm.addMessage('Starting to look for oak right away.', 'bot');

    assert.equal(pEntry.sender, 'player');
    assert.equal(bEntry.sender, 'bot');
    assert.ok(pEntry.event_id.startsWith('evt_'));
    assert.ok(bEntry.event_id.startsWith('evt_'));

    const ids = rm.getMessageIds();
    assert.equal(ids.length, 2);
    assert.equal(ids[0], pEntry.event_id);
    assert.equal(ids[1], bEntry.event_id);
  });

  // Tests that messages are labeled and formatted for the M0 prompt.
  test('formats the conversation text correctly for the M0 prompt', () => {
    const rm = new RecentMessages(6);
    rm.addMessage('Is it safe here?', 'player');
    rm.addMessage('No threats in sight.', 'bot');

    const formatted = rm.formatForPrompt();
    assert.ok(formatted.includes('[PLAYER]: Is it safe here?'));
    assert.ok(formatted.includes('[BOT]: No threats in sight.'));
  });

  // Confirms that the default description text is returned when the history is empty.
  test('returns a proper fallback for an empty conversation window', () => {
    const rm = new RecentMessages(6);
    assert.equal(rm.count(), 0);
    assert.equal(rm.getLastMessage(), undefined);
    assert.match(rm.formatForPrompt(), /no recent conversation history/i);
  });
});

describe('extractMemoryCandidate (Memory Candidate Extraction)', () => {
  // Tests that messages with direct approval phrases are marked direct_approve.
  test('marks explicit direct approval phrases like "remember this" as direct_approve', () => {
    for (const phrase of DIRECT_APPROVAL_PHRASES) {
      const candidate = extractMemoryCandidate(`${phrase}, this is our main base`, {
        position: { x: 10, y: 64, z: 20 },
        worldId: 'world_main',
        dimension: 'overworld',
      });

      assert.ok(candidate !== null);
      assert.equal(candidate.policy_action, 'direct_approve');
      assert.equal(candidate.status, 'approved');
      assert.equal(candidate.features.explicit_memory_request, true);
      assert.ok(candidate.candidate_id.startsWith('cand_'));
    }
  });

  // Verifies that an ask_confirmation decision is made for place naming without explicit approval.
  test('produces an ask_confirmation candidate for an ordinary place statement', () => {
    const candidate = extractMemoryCandidate('This is our home and camp area.', {
      position: { x: 50, y: 65, z: -10 },
      worldId: 'world_main',
      dimension: 'overworld',
    });

    assert.ok(candidate !== null);
    assert.equal(candidate.policy_action, 'ask_confirmation');
    assert.equal(candidate.status, 'pending');
    assert.equal(candidate.features.player_named_location, true);
    assert.equal(candidate.candidate_type, 'named_place');
  });

  // Verifies that resource and chest messages map to the right candidate type.
  test('classifies resource and chest statements correctly', () => {
    const resourceCand = extractMemoryCandidate('I found diamond and iron ore here.');
    assert.ok(resourceCand !== null);
    assert.equal(resourceCand.candidate_type, 'resource_location');
    assert.equal(resourceCand.features.contains_resource, true);

    const chestCand = extractMemoryCandidate('The chest is here, extra wood goes inside.');
    assert.ok(chestCand !== null);
    assert.equal(chestCand.candidate_type, 'chest_location');
    assert.equal(chestCand.features.contains_chest, true);
  });

  // Tests that no candidate is produced from small talk without information value or empty messages.
  test('produces no candidate from ordinary chat without memory value', () => {
    const c1 = extractMemoryCandidate('Hello bot, how are you?');
    assert.equal(c1, null);

    const c2 = extractMemoryCandidate('The weather is very nice today.');
    assert.equal(c2, null);

    const c3 = extractMemoryCandidate('   ');
    assert.equal(c3, null);
  });
});

describe('ConfirmationManager (Player Approve/Reject Flow and Safety)', () => {
  // Tests preparing the confirmation question and putting the candidate on hold.
  test('stores the pending candidate and prepares a confirmation question', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('This is our hidden shelter.')!;

    const pending = manager.requestConfirmation(candidate);
    assert.equal(manager.hasPending(), true);
    assert.ok(pending.promptMessage.includes('Should I save this location to memory'));
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);
  });

  // Tests that confirmation replies from an unauthorized user are rejected with an error.
  test('blocks an unauthorized player from confirming and throws', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('This is the mine entrance.')!;
    manager.requestConfirmation(candidate);

    assert.throws(
      () => manager.handlePlayerResponse('UnauthorizedUser', 'yes'),
      UnauthorizedPlayerError,
    );
  });

  // Verifies that a positive reply from the authorized player approves the candidate and produces an event and feedback.
  test('approves the candidate on an authorized positive reply (yes/confirm), producing evidence and feedback', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('This is the mine entrance.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'Yes, save');
    assert.equal(result.status, 'approved');
    assert.equal(result.candidate?.status, 'approved');
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), true);

    // The produced event and feedback records must be valid.
    assert.ok(result.event !== undefined);
    assert.ok(result.event.event_id.startsWith('evt_'));
    assert.equal(result.event.event_type, 'confirmation');

    assert.ok(result.feedback !== undefined);
    assert.ok(result.feedback.feedback_id.startsWith('fb_'));
    assert.equal(result.feedback.player_response, 'approved');
    assert.equal(result.feedback.simulated_reward, 1.0);
  });

  // Verifies that a negative reply from the authorized player rejects the candidate with a penalty reward.
  test('rejects the candidate on an authorized negative reply (no/cancel) and produces a penalty reward', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('This is a useless place.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'no');
    assert.equal(result.status, 'rejected');
    assert.equal(result.candidate?.status, 'rejected');
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);

    assert.ok(result.feedback !== undefined);
    assert.equal(result.feedback.player_response, 'rejected');
    assert.equal(result.feedback.simulated_reward, -0.25);
  });

  // Tests that the candidate stays on hold for an ambiguous reply with neither approval nor rejection.
  test('keeps the candidate pending on an ambiguous reply', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('This is the forest house.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'Maybe, we will see later');
    assert.equal(result.status, 'pending');
    assert.equal(manager.hasPending(), true);
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);
  });

  // Safety check: go_to must not be possible to an entity id that is not in the approved list.
  test('safety: rejects go_to to an unapproved target id', () => {
    const manager = new ConfirmationManager(mockConfig);
    const approvedEntities = new Map<string, { entity_id: `ent_${string}` }>();
    approvedEntities.set('ent_verified_chest', { entity_id: 'ent_verified_chest' });

    assert.equal(manager.canExecuteGoTo('ent_verified_chest', approvedEntities), true);
    assert.equal(manager.canExecuteGoTo('ent_unverified_location', approvedEntities), false);
  });
});
