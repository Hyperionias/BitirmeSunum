/**
 * observation.test.ts
 *
 * Bu dosya gozlem katmaninin gorunurluk ve blok gozlem davranislarini test eder.
 * Kapsanan moduller:
 *   - src/observation/visibility.js (isTargetVisible): hedefin mesafe ve gorus
 *     hattina gore gorunur olup olmadigini dogrular.
 *   - src/observation/observer.js (WorldObserver): gorunur bloklar icin kanitli
 *     olay uretir; mukerer taramalari ve duvar arkasindaki bloklari eler.
 * Bu testler botun yalnizca gorunur olarak isaretlenmis veriyi kullandigini garantiler.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isTargetVisible } from '../../src/observation/visibility.js';
import { WorldObserver } from '../../src/observation/observer.js';
import type { SkillWorldAdapter } from '../../src/skills/contracts.js';

// 16 blok icinde ve acik gorus hattinda hedef gorunur sayilir; mesafe sinir altinda kalir.
test('isTargetVisible: 16 blok içi ve açık görüş hattında true döner', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 10, y: 64, z: 0 }, 16, true);
  assert.equal(result.visible, true);
  assert.ok(result.distance <= 16);
});

// Mesafe siniri asildiginda hedef reddedilir ve gerekce olarak mesafe bildirilir.
test('isTargetVisible: 16 blok dışındaki hedefi reddeder', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 20, y: 64, z: 0 }, 16, true);
  assert.equal(result.visible, false);
  assert.match(result.reason ?? '', /Mesafe sınırı aşıldı/);
});

// Gorus hatti kapaliysa (duvar arkasi) hedef reddedilir ve engel gerekcesi bildirilir.
test('isTargetVisible: görüş hattı kapalı (duvar arkası) ise reddeder', () => {
  const result = isTargetVisible({ x: 0, y: 64, z: 0 }, { x: 5, y: 64, z: 0 }, 16, false);
  assert.equal(result.visible, false);
  assert.match(result.reason ?? '', /Görüş hattı engellendi/);
});

// WorldObserver gorunur blok icin kanitli olay uretir; tekrar taramada mukerer kayit uretmez.
test('WorldObserver: görünür blok için kanıtlı olay üretir ve mükerrerleri eler', () => {
  // SkillWorldAdapter arayuzunun sahte (mock) uygulamasi; test icin gerekli metotlari saglar.
  const mockWorld: SkillWorldAdapter = {
    getBotState: () => ({ world_id: 'w1', dimension: 'overworld', position: { x: 0, y: 64, z: 0 } }),
    getAuthorizedPlayerState: () => null,
    resolveApprovedEntity: () => undefined,
    moveToPosition: async () => {},
    followPlayerStep: async () => {},
    findVisibleOakLogs: () => [],
    mineAndCollectOakLog: async () => {},
    getInventoryItemCount: () => 0,
    isInventoryFull: () => false,
    openChestSession: async () => ({ getChestItemCount: () => 0, depositItems: async () => 0, close: async () => {} }),
    clearPathfinderGoal: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    closeActiveContainer: async () => {},
  };

  const observer = new WorldObserver(mockWorld, 16);

  // 1. Gorunur blok -> Olay uretilmeli
  const evt1 = observer.observeBlock({
    position: { x: 4, y: 64, z: 0 },
    block_type: 'minecraft:diamond_ore',
    has_line_of_sight: true,
  });
  assert.ok(evt1);
  assert.equal(evt1.schema_version, '1.0');
  assert.ok(evt1.event_id.startsWith('evt_'));
  assert.equal(evt1.evidence.line_of_sight, true);

  // 2. Ayni blok tekrar tarandiginda mukerrer kayit uretilmemeli
  const evtRepeat = observer.observeBlock({
    position: { x: 4, y: 64, z: 0 },
    block_type: 'minecraft:diamond_ore',
    has_line_of_sight: true,
  });
  assert.equal(evtRepeat, null);

  // 3. Duvar arkasi blok filtrelenmeli
  const evtHidden = observer.observeBlock({
    position: { x: 6, y: 64, z: 0 },
    block_type: 'minecraft:gold_ore',
    has_line_of_sight: false,
  });
  assert.equal(evtHidden, null);
});
