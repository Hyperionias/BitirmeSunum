// Izinli becerilerin belirleyici (deterministik) senaryo testi.
// Girdi: sabit senaryo yapilandirmasi, sahte (stub) dunya adaptoru ve onceden
//        hazirlanmis ajan yanitlari adim listesi.
// Cikti: iki calistirmanin birebir ayni sonuc urettigi ve her adimin beklenen
//        durumu (verified_success veya failed) dogrulanir.
// Rol: follow_player, go_to, collect_oak, deposit ve stop becerilerinin onay
//      kurallari dahil tekrar uretilebilir calistigini kanitlar.

import assert from 'node:assert/strict';
import test from 'node:test';
import { BotLifecycleManager } from '../../src/bot/lifecycle.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Entity, EntityId, Position } from '../../src/domain/types.js';
import type { AgentResponse } from '../../src/llm/response-schema.js';
import { OAK_LOG_ITEM_NAME } from '../../src/skills/collect-oak.js';
import type { ChestSession, SkillResult, SkillWorldAdapter } from '../../src/skills/contracts.js';
import { CompanionSkillExecutor } from '../../src/skills/executor.js';

// Test boyunca sabit kalan senaryo yapilandirmasi.
const scenarioConfig: AppConfig = {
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
    chat_model: 'qwen2.5:7b',
    embedding_model: 'nomic-embed-text',
    request_timeout_ms: 30000,
  },
  observation: {
    max_distance_blocks: 16,
    require_line_of_sight: true,
  },
  skills: {
    timeout_ms: 5000,
    max_replans: 2,
  },
  memory_mode: 'M2',
  pretest_settings_frozen: false,
};

// Sahte dunya ve adimlarla beceri akisini calistirip sonuclari dondurur.
async function runDeterministicSkillScenario(): Promise<readonly SkillResult[]> {
  // Bot ve oyuncunun baslangic konumlari.
  let botPosition: Position = { x: 0, y: 64, z: 0 };
  const playerPosition: Position = { x: 4, y: 64, z: 0 };
  // Onayli varlik haritasi: mesire korusu ve kamp sandigi.
  const approvedEntities = new Map<EntityId, Entity>([
    [
      'ent_oak_grove',
      {
        entity_id: 'ent_oak_grove',
        type: 'resource',
        name: 'Meşe Korusu',
        world_id: 'world_s3',
        dimension: 'minecraft:overworld',
        position: { x: 10, y: 64, z: 4 },
        evidence_ids: ['evt_obs_1'],
        source: 'bot_observation',
        observed_at: '2026-10-20T12:00:00+03:00',
      },
    ],
    [
      'ent_camp_chest',
      {
        entity_id: 'ent_camp_chest',
        type: 'chest',
        name: 'Kamp Sandığı',
        world_id: 'world_s3',
        dimension: 'minecraft:overworld',
        position: { x: 2, y: 64, z: 2 },
        evidence_ids: ['evt_obs_2'],
        source: 'player_statement',
        observed_at: '2026-10-20T12:01:00+03:00',
      },
    ],
  ]);

  // Baslangicta gorunur olan mesire kutukleri.
  let visibleLogs: Position[] = [
    { x: 10, y: 64, z: 4 },
    { x: 11, y: 64, z: 4 },
    { x: 10, y: 65, z: 4 },
  ];
  let botOakCount = 0;
  let chestOakCount = 0;

  // Gercek oyuna dokunmayan sahte dunya adaptoru.
  const world: SkillWorldAdapter = {
    getBotState: () => ({
      world_id: 'world_s3',
      dimension: 'minecraft:overworld',
      position: botPosition,
    }),
    getAuthorizedPlayerState: () => ({
      username: 'Steve',
      world_id: 'world_s3',
      dimension: 'minecraft:overworld',
      position: playerPosition,
      visible: true,
    }),
    resolveApprovedEntity: (id) => approvedEntities.get(id),
    moveToPosition: async (target) => {
      botPosition = { x: target.x - 1, y: target.y, z: target.z };
    },
    followPlayerStep: async (target) => {
      botPosition = { x: target.x - 1, y: target.y, z: target.z };
    },
    findVisibleOakLogs: () => visibleLogs,
    // Kutuk madenciligini taklit eder ve bot sayacini artirir.
    mineAndCollectOakLog: async (blockPos) => {
      visibleLogs = visibleLogs.filter(
        (p) => p.x !== blockPos.x || p.y !== blockPos.y || p.z !== blockPos.z,
      );
      botOakCount += 1;
    },
    getInventoryItemCount: (name) => (name === OAK_LOG_ITEM_NAME ? botOakCount : 0),
    isInventoryFull: () => false,
    // Sandik oturumunu taklit eder; depozito envanterden sandiga tasir.
    openChestSession: async (): Promise<ChestSession> => ({
      getChestItemCount: (name) => (name === OAK_LOG_ITEM_NAME ? chestOakCount : 0),
      depositItems: async (_name, count) => {
        const moved = Math.min(botOakCount, count);
        botOakCount -= moved;
        chestOakCount += moved;
        return moved;
      },
      close: async () => {},
    }),
    clearPathfinderGoal: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    closeActiveContainer: async () => {},
  };

  // Bot yasam dongusu ve beceri yurutucusu sahte dunya uzerinde kurulur.
  const lifecycle = new BotLifecycleManager(scenarioConfig);
  const executor = new CompanionSkillExecutor(world);
  // Senaryonun izledigi alti ajan yaniti adimi.
  const steps: AgentResponse[] = [
    {
      reply: 'Seni takip ediyorum.',
      evidence_ids: ['evt_obs_1'],
      action: 'follow_player',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
    {
      reply: 'Onaysız hedef denemesi.',
      evidence_ids: ['evt_obs_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_unapproved_cave' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
    {
      reply: 'Onaylı meşe korusuna gidiyorum.',
      evidence_ids: ['evt_obs_1'],
      action: 'go_to',
      action_args: { target_entity_id: 'ent_oak_grove' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
    {
      reply: '3 meşe kütüğü topluyorum.',
      evidence_ids: ['evt_obs_1'],
      action: 'collect_oak',
      action_args: { count: 3 },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
    {
      reply: 'Toplanan meşeleri kamp sandığına bırakıyorum.',
      evidence_ids: ['evt_obs_2'],
      action: 'deposit',
      action_args: { chest_entity_id: 'ent_camp_chest' },
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
    {
      reply: 'Duruyorum.',
      evidence_ids: [],
      action: 'stop',
      action_args: {},
      memory_decision: { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Yok' },
    },
  ];

  const results: SkillResult[] = [];
  // Her adim icin yeni bir beceri baglami olustur ve calistir.
  for (const step of steps) {
    const ctx = lifecycle.createSkillContext(1000, true);
    results.push(await executor.execute(step, ctx));
  }
  lifecycle.cancelActiveSkill();
  return results;
}

// Beceri akisini iki kez calistirir ve sonuclarin birebir ayni oldugunu dogrular.
test('Tekrar üretilebilir beceri senaryosu: takip, onaysız go_to reddi, onaylı go_to, meşe toplama, sandığa bırakma ve stop', async () => {
  const run1 = await runDeterministicSkillScenario();
  const run2 = await runDeterministicSkillScenario();

  // Ayni senaryo ayni sonuc dizisini uretmelidir.
  assert.deepEqual(run1, run2);
  // Her adimin beklenen durumunu kontrol et.
  assert.equal(run1[0]?.status, 'verified_success'); // follow_player
  assert.equal(run1[1]?.status, 'failed'); // onaysiz go_to reddedilmeli
  assert.equal(run1[2]?.status, 'verified_success'); // onayli go_to
  assert.equal(run1[3]?.status, 'verified_success'); // collect_oak (3 adet)
  assert.equal(run1[4]?.status, 'verified_success'); // deposit (sandik artisi dogrulandi)
  assert.equal(run1[5]?.status, 'verified_success'); // stop
});
