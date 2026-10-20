/**
 * bot-lifecycle.test.ts - Bot yasam dongusu ve yetkilendirme birim testleri.
 *
 * Bu dosya asagidaki modulleri test eder:
 *   - src/bot/owner.ts: Yetkili oyuncu dogrulamasi (isAuthorizedPlayer) ve ozel hata sinifi.
 *   - src/bot/connection.ts: Mineflayer baglanti parametrelerinin aktarimi (createBotConnection).
 *   - src/bot/lifecycle.ts: Beceri baglami yonetimi, zaman asimi ve gorev iptali (BotLifecycleManager).
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bot } from 'mineflayer';
import { createBotConnection, type BotFactory } from '../../src/bot/connection.js';
import { BotLifecycleManager } from '../../src/bot/lifecycle.js';
import { isAuthorizedPlayer, UnauthorizedPlayerError } from '../../src/bot/owner.js';
import type { AppConfig } from '../../src/config/schema.js';

// Testler icin temel yapilandirma sabiti.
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
  ollama: {
    base_url: 'http://127.0.0.1:11434',
    chat_model: 'llama3',
    embedding_model: 'nomic-embed-text',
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

// Yapilandirmadaki yetkili oyuncu adiyla tam eslesen kullaniciyi onaylar.
test('isAuthorizedPlayer: tam eşleşen oyuncu adını onaylar', () => {
  assert.equal(isAuthorizedPlayer('Steve', baseConfig), true);
});

// Oyuncu adindaki bosluk ve buyuk-kucuk harf farkliliklarini tolere eder.
test('isAuthorizedPlayer: büyük-küçük harf ve boşluk farkını tolere eder', () => {
  assert.equal(isAuthorizedPlayer('  steve  ', baseConfig), true);
});

// Yapilandirmada tanimli olmayan baska bir oyuncu adini yetkisiz olarak reddeder.
test('isAuthorizedPlayer: yetkisiz oyuncuyu reddeder', () => {
  assert.equal(isAuthorizedPlayer('Alex', baseConfig), false);
});

// player_username null olarak ayarlandiginda guvenlik geregi herkese false doner.
test('isAuthorizedPlayer: player_username null iken false döner', () => {
  const configWithoutPlayer: AppConfig = {
    ...baseConfig,
    minecraft: { ...baseConfig.minecraft, player_username: null },
  };
  assert.equal(isAuthorizedPlayer('Steve', configWithoutPlayer), false);
});

// UnauthorizedPlayerError sinifinin hata adini ve mesajini dogru tanimladigini test eder.
test('UnauthorizedPlayerError: adı ve mesajı doğru ayarlar', () => {
  const err = new UnauthorizedPlayerError('Yetkisiz erişim denemesi');
  assert.equal(err.name, 'UnauthorizedPlayerError');
  assert.equal(err.message, 'Yetkisiz erişim denemesi');
  assert.equal(err instanceof Error, true);
});

// createBotConnection fonksiyonunun yapilandirma parametrelerini fabrikaya eksiksiz aktardigini dogrular.
test('createBotConnection: yapılandırma parametrelerini fabrikaya aktarır', () => {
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

// Surum null verildiginde options.version alaninin eklenmedigini teyit eder.
test('createBotConnection: version null iken options.version eklenmez', () => {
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

// BotLifecycleManager varsayilan ayarlarla gecerli bir SkillContext uretir.
test('BotLifecycleManager: varsayılan ayarlarla beceri bağlamı üretir', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext();

  assert.equal(context.timeout_ms, 5000);
  assert.equal(context.player_authorized, true);
  assert.equal(context.signal.aborted, false);
  manager.cancelActiveSkill();
});

// Ozel sure siniri ve yetki parametreleri ile baglam olusturmayi test eder.
test('BotLifecycleManager: özel süre ve yetki durumuyla bağlam üretir', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext(2500, false);

  assert.equal(context.timeout_ms, 2500);
  assert.equal(context.player_authorized, false);
  assert.equal(context.signal.aborted, false);
  manager.cancelActiveSkill();
});

// cancelActiveSkill cagrildiginda aktif sinyalin iptal edildigini ve sebebin aktarildigini dogrular.
test('BotLifecycleManager: cancelActiveSkill sinyali iptal eder ve nedeni iletir', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext();

  manager.cancelActiveSkill('Manuel iptal');
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason, 'Manuel iptal');
});

// Yeni bir beceri baslatildiginda eski baglamin otomatik iptal edildigini dogrular.
test('BotLifecycleManager: yeni bağlam açıldığında önceki bağlamı otomatik iptal eder', () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context1 = manager.createSkillContext();
  const context2 = manager.createSkillContext();

  assert.equal(context1.signal.aborted, true);
  assert.equal(context1.signal.reason, 'Superseded by new skill');
  assert.equal(context2.signal.aborted, false);
  manager.cancelActiveSkill();
});

// Zaman asimi suresi doldugunda sinyalin otomatik olarak iptal edildigini dogrular.
test('BotLifecycleManager: zaman aşımında sinyali iptal eder', async () => {
  const manager = new BotLifecycleManager(baseConfig);
  const context = manager.createSkillContext(50);

  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason, 'Skill timeout exceeded');
});

// stopBot cagrildiginda hem aktif becerinin iptal edildigini hem de bot.quit cagrildigini dogrular.
test('BotLifecycleManager: stopBot beceriyi iptal eder ve bot.quit çağırır', async () => {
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
