/**
 * conversation.test.ts - Konusma katmani birim testleri.
 *
 * Bu dosya asagidaki modulleri test eder:
 *   - RecentMessages: Son 6 konusma mesajini tutma, kaydirma ve M0 istemine bicimlendirme.
 *   - extractMemoryCandidate: Konusma metinlerinden dogrudan onay ve aday tespiti.
 *   - ConfirmationManager: Oyuncu onay/ret akisi, yetki denetimi ve guvenlik kurallari.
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

// Test yapilandirma nesnesi.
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
    timeout_ms: 300000,
    max_replans: 2,
  },
  memory_mode: 'M0',
  pretest_settings_frozen: false,
};

describe('RecentMessages (Konuşma Penceresi)', () => {
  // Kuyruk boyutunu asan eski iletilerin otomatik cikarildigini test eder.
  test('varsayılan olarak en fazla 6 mesaj saklar ve en eskiyi çıkarır', () => {
    const rm = new RecentMessages(6);
    for (let i = 1; i <= 8; i++) {
      rm.addMessage(`Mesaj ${i}`);
    }

    assert.equal(rm.count(), 6);
    const messages = rm.getRecentMessages();
    assert.deepEqual(messages, [
      'Mesaj 3',
      'Mesaj 4',
      'Mesaj 5',
      'Mesaj 6',
      'Mesaj 7',
      'Mesaj 8',
    ]);
  });

  // Gonderici rolunun (player/bot) ve olay on ekinin (evt_*) dogru tutuldugunu test eder.
  test('gönderici tipini (player/bot) ve olay kimliğini (evt_*) doğru saklar', () => {
    const rm = new RecentMessages(6);
    const pEntry = rm.addMessage('Odun toplayalım.', 'player');
    const bEntry = rm.addMessage('Hemen meşe aramaya başlıyorum.', 'bot');

    assert.equal(pEntry.sender, 'player');
    assert.equal(bEntry.sender, 'bot');
    assert.ok(pEntry.event_id.startsWith('evt_'));
    assert.ok(bEntry.event_id.startsWith('evt_'));

    const ids = rm.getMessageIds();
    assert.equal(ids.length, 2);
    assert.equal(ids[0], pEntry.event_id);
    assert.equal(ids[1], bEntry.event_id);
  });

  // M0 istemi icin iletilerin etiketlenerek bicimlendirildigini test eder.
  test('M0 istemi için konuşma metnini doğru biçimlendirir', () => {
    const rm = new RecentMessages(6);
    rm.addMessage('Burası güvenli mi?', 'player');
    rm.addMessage('Etrafta tehdit görünmüyor.', 'bot');

    const formatted = rm.formatForPrompt();
    assert.ok(formatted.includes('[PLAYER]: Burası güvenli mi?'));
    assert.ok(formatted.includes('[BOT]: Etrafta tehdit görünmüyor.'));
  });

  // Konusma gecmisi bosken isteme varsayilan aciklama metninin donduruldugunu teyit eder.
  test('boş konuşma penceresinde uygun geri dönüş yapar', () => {
    const rm = new RecentMessages(6);
    assert.equal(rm.count(), 0);
    assert.equal(rm.getLastMessage(), undefined);
    assert.match(rm.formatForPrompt(), /geçmişi bulunmuyor/i);
  });
});

describe('extractMemoryCandidate (Hafıza Adayı Çıkarımı)', () => {
  // Dogrudan onay ifadeleri iceren mesajlarin direct_approve olarak isaretlendigini test eder.
  test('açık "bunu hatırla" gibi doğrudan onay ifadelerini direct_approve olarak işaretler', () => {
    for (const phrase of DIRECT_APPROVAL_PHRASES) {
      const candidate = extractMemoryCandidate(`${phrase}, burası bizim ana üssümüz`, {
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

  // Acik onay olmayan konum adlandirmalarinda ask_confirmation karari verildigini dogrular.
  test('sıradan konum ifadesinde onay sorulacak aday (ask_confirmation) üretir', () => {
    const candidate = extractMemoryCandidate('Burası evimiz ve kamp alanımız.', {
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

  // Kaynak ve sandik belirten mesajlarin uygun aday turune donusturuldugunu dogrular.
  test('kaynak ve sandık ifadelerini doğru sınıflandırır', () => {
    const resourceCand = extractMemoryCandidate('Burada elmas ve demir cevheri buldum.');
    assert.ok(resourceCand !== null);
    assert.equal(resourceCand.candidate_type, 'resource_location');
    assert.equal(resourceCand.features.contains_resource, true);

    const chestCand = extractMemoryCandidate('Sandık burada, fazla odunları bırakalım.');
    assert.ok(chestCand !== null);
    assert.equal(chestCand.candidate_type, 'chest_location');
    assert.equal(chestCand.features.contains_chest, true);
  });

  // Bilgi degeri tasimayan genel sohbet ve bos iletilerden aday uretilmedigini test eder.
  test('hafıza değeri taşımayan sıradan sohbet mesajlarından aday üretmez', () => {
    const c1 = extractMemoryCandidate('Merhaba bot, nasılsın?');
    assert.equal(c1, null);

    const c2 = extractMemoryCandidate('Hava bugün çok güzel.');
    assert.equal(c2, null);

    const c3 = extractMemoryCandidate('   ');
    assert.equal(c3, null);
  });
});

describe('ConfirmationManager (Oyuncu Onay/Ret Akışı ve Güvenlik)', () => {
  // Onay sorusunun hazirlanmasi ve adayin bekleme durumuna alinmasini test eder.
  test('onay bekleyen adayı kaydeder ve onay sorusu hazırlar', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('Burası gizli sığınağımız.')!;

    const pending = manager.requestConfirmation(candidate);
    assert.equal(manager.hasPending(), true);
    assert.ok(pending.promptMessage.includes('Bu konumu hafızama kaydedeyim mi'));
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);
  });

  // Yetkisiz kullanicidan gelen onay yanitlarinin reddedildigini ve hata firlatildigini test eder.
  test('yetkisiz oyuncunun onay vermesini engeller ve hata fırlatır', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('Burası maden girişi.')!;
    manager.requestConfirmation(candidate);

    assert.throws(
      () => manager.handlePlayerResponse('UnauthorizedUser', 'evet'),
      UnauthorizedPlayerError,
    );
  });

  // Yetkili oyuncunun olumlu yanitinda adayin onaylanip olay ve geri bildirim uretildigini dogrular.
  test('yetkili oyuncunun onay yanıtında (evet/onay) adayı onaylar, kanıt ve feedback üretir', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('Burası maden girişi.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'Evet, kaydet');
    assert.equal(result.status, 'approved');
    assert.equal(result.candidate?.status, 'approved');
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), true);

    // Uretilen olay ve geri bildirim kayitlari gecerli olmali.
    assert.ok(result.event !== undefined);
    assert.ok(result.event.event_id.startsWith('evt_'));
    assert.equal(result.event.event_type, 'confirmation');

    assert.ok(result.feedback !== undefined);
    assert.ok(result.feedback.feedback_id.startsWith('fb_'));
    assert.equal(result.feedback.player_response, 'approved');
    assert.equal(result.feedback.simulated_reward, 1.0);
  });

  // Yetkili oyuncunun olumsuz yanitinda adayin reddedilip ceza odulu uretildigini dogrular.
  test('yetkili oyuncunun ret yanıtında (hayır/iptal) adayı reddeder ve ceza ödülü üretir', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('Burası gereksiz bir yer.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'hayır');
    assert.equal(result.status, 'rejected');
    assert.equal(result.candidate?.status, 'rejected');
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);

    assert.ok(result.feedback !== undefined);
    assert.equal(result.feedback.player_response, 'rejected');
    assert.equal(result.feedback.simulated_reward, -0.25);
  });

  // Ne onay ne ret iceren belirsiz yanitlarda adayin askida tutuldugunu test eder.
  test('belirsiz yanıtta adayı beklemede tutar', () => {
    const manager = new ConfirmationManager(mockConfig);
    const candidate = extractMemoryCandidate('Burası orman evi.')!;
    manager.requestConfirmation(candidate);

    const result = manager.handlePlayerResponse('Hyperion', 'Bilmiyorum bakarız');
    assert.equal(result.status, 'pending');
    assert.equal(manager.hasPending(), true);
    assert.equal(manager.isCandidateApproved(candidate.candidate_id), false);
  });

  // Guvenlik denetimi: Onayli listede yer almayan varlik kimligine go_to yapilamayacagini dogrular.
  test('güvenlik: onaylanmamış hedef kimliğine go_to çağrısını reddeder', () => {
    const manager = new ConfirmationManager(mockConfig);
    const approvedEntities = new Map<string, { entity_id: `ent_${string}` }>();
    approvedEntities.set('ent_verified_chest', { entity_id: 'ent_verified_chest' });

    assert.equal(manager.canExecuteGoTo('ent_verified_chest', approvedEntities), true);
    assert.equal(manager.canExecuteGoTo('ent_unverified_location', approvedEntities), false);
  });
});
