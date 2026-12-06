/**
 * bot-lifecycle.test.ts - Bot lifecycle and authorization unit tests.
 *
 * This file tests the following modules:
 *   - src/bot/owner.ts: authorized player verification (isAuthorizedPlayer) and the custom error class.
 *   - src/bot/connection.ts: passing Mineflayer connection parameters (createBotConnection).
 *   - src/bot/lifecycle.ts: skill context management, timeout and task cancellation (BotLifecycleManager).
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bot } from 'mineflayer';
import { createBotConnection, type BotFactory } from '../../src/bot/connection.js';
import { BotLifecycleManager } from '../../src/bot/lifecycle.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../../src/bot/owner.js';
import type { AppConfig } from '../../src/config/schema.js';

// Base configuration constant for the tests.
const baseConfig: AppConfig = {
  schema_version: '1.0',
  minecraft: {
    host: '127.0.0.1',
    port: 25565,
    bot_username: 'CompanionBot',
    player_username: 'Steve',
    version: '1.20.4',
    auth: 'offline',
  },
  google_ai: {
    api_key: 'test-key',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    chat_model: 'gemini-2.5-flash',
    embedding_model: 'gemini-embedding-2',
    request_timeout_ms: 10000,
  },
  observation: {
    max_distance_blocks: 16,
    require_line_of_sight: true,
  },
  skills: {
    timeout_ms: 5000,
    max_replans: 3,
  },
  memory_mode: 'M2',
  pretest_settings_frozen: true,
};

// Approves a user exactly matching the authorized player name in the configuration.
test('isAuthorizedPlayer: approves an exactly matching player name', () => {
  assert.equal(isAuthorizedPlayer('Steve', baseConfig), true);
});

// Tolerates whitespace and case differences in the player name.
test('isAuthorizedPlayer: tolerates case and whitespace differences', () => {
  assert.equal(isAuthorizedPlayer('  steve  ', baseConfig), true);
});

// Rejects another player name not defined in the configuration as unauthorized.
test('isAuthorizedPlayer: rejects an unauthorized player', () => {
  assert.equal(isAuthorizedPlayer('Alex', baseConfig), false);
});

// When player_username is null, returns false for everyone for safety.
test('isAuthorizedPlayer: returns false when player_username is null', () => {
  const configWithoutPlayer: AppConfig = {
    ...baseConfig,
    minecraft: { ...baseConfig.minecraft, player_username: null },
  };
  assert.equal(isAuthorizedPlayer('Steve', configWithoutPlayer), false);
});

// Tests that UnauthorizedPlayerError defines the error name and message correctly.
test('UnauthorizedPlayerError: sets name and message correctly', () => {
  const err = new UnauthorizedPlayerError('Unauthorized access attempt');
  assert.equal(err.name, 'UnauthorizedPlayerError');
  assert.equal(err.message, 'Unauthorized access attempt');
  assert.equal(err instanceof Error, true);
});

// Verifies that createBotConnection passes all configuration parameters to the factory.
test('createBotConnection: passes configuration parameters to the factory', () => {
  let capturedOptions: Parameters<BotFactory>[0] | undefined;
  const mockFactory: BotFactory = (opts) => {
    capturedOptions = opts;
    return {} as Bot;
  };

  createBotConnection(baseConfig, mockFactory);
  assert.ok(capturedOptions);
  assert.equal(capturedOptions.host, '127.0.0.1');
  assert.equal(capturedOptions.port, 25565);
  assert.equal(capturedOptions.username, 'CompanionBot');
  assert.equal(capturedOptions.auth, 'offline');
  assert.equal(capturedOptions.version, '1.20.4');
});

// Confirms that options.version is not added when version is null.
test('createBotConnection: options.version is not added when version is null', () => {
  const configNoVersion: AppConfig = {
    ...baseConfig,
    minecraft: { ...baseConfig.minecraft, version: null },
  };
  let capturedOptions: any;
  const mockFactory: BotFactory = (opts) => {
    capturedOptions = opts;
    return {} as Bot;
  };

  createBotConnection(configNoVersion, mockFactory);
  assert.equal(capturedOptions.version, undefined);
});

// BotLifecycleManager produces a valid SkillContext with default settings.
test('BotLifecycleManager: produces a skill context with default settings', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext();

  assert.equal(context.timeout_ms, 5000);
  assert.equal(context.player_authorized, true);
  assert.equal(context.signal.aborted, false);
  manager.cancelActiveSkill();
});

// Tests creating a context with a custom timeout and authorization parameters.
test('BotLifecycleManager: produces a context with custom timeout and authorization', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext(2500, false);

  assert.equal(context.timeout_ms, 2500);
  assert.equal(context.player_authorized, false);
  assert.equal(context.signal.aborted, false);
  manager.cancelActiveSkill();
});

// Verifies that calling cancelActiveSkill aborts the active signal and passes the reason.
test('BotLifecycleManager: cancelActiveSkill aborts the signal and passes the reason', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext();

  manager.cancelActiveSkill('Manual cancel');
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason, 'Manual cancel');
});

// Verifies that starting a new skill automatically aborts the old context.
test('BotLifecycleManager: opening a new context automatically aborts the previous one', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context1 = manager.createSkillContext();
  const context2 = manager.createSkillContext();

  assert.equal(context1.signal.aborted, true);
  assert.equal(context1.signal.reason, 'Superseded by new skill');
  assert.equal(context2.signal.aborted, false);
  manager.cancelActiveSkill();
});

// Verifies that the signal is aborted automatically when the timeout expires.
test('BotLifecycleManager: aborts the signal on timeout', async () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext(50);

  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason, 'Skill timeout exceeded');
});

// Verifies that stopBot both aborts the active skill and calls bot.quit.
test('BotLifecycleManager: stopBot aborts the skill and calls bot.quit', async () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext();

  let quitCalled = false;
  const mockBot = {
    quit: () => {
      quitCalled = true;
    },
  } as unknown as Bot;

  await manager.stopBot(mockBot);
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason, 'Bot stop command executed');
  assert.equal(quitCalled, true);
});
