# Yerel hafıza dosyaları

Bu klasör yoldaşın çalışma sırasında üreteceği yerel ve denetlenebilir kayıtların başlangıç yapısını içerir. Dosyalar şu anda boştur; yazılım tamamlanmış veya eğitim yapılmış değildir.

## Dosyalar

- `events.jsonl`: gözlem, konuşma, onay ve durum değişikliği olaylarının eklemeli günlüğü.
- `candidates.jsonl`: kalıcı hafıza için değerlendirilen geçici adaylar.
- `feedback.jsonl`: politika eylemi, otomatik etiket, ödül ve varsa gerçek oyuncu yanıtı.
- `entities.json`: doğrulanmış oyuncu, yer, kaynak ve sandık varlıklarının güncel görünümü.
- `relations.json`: dayanak olay kimlikleri bulunan doğrulanmış ilişkiler.
- `policy.json`: bağlamsal bandit politikasının eğitim durumu ve karar değerleri.

## Örnek olay satırı

```json
{"schema_version":"1.0","event_id":"evt_20260923_0001","event_type":"observation","source":"bot_observation","world_id":"world_main","dimension":"overworld","observed_at":"2026-09-23T18:00:00+03:00","position":{"x":120,"y":64,"z":-35},"summary":"Nehir yakınındaki mağarada elmas cevheri görüldü.","evidence":{"block_type":"minecraft:diamond_ore","line_of_sight":true,"distance":8.4},"supersedes":null}
```

## Örnek hafıza adayı

```json
{"schema_version":"1.0","candidate_id":"cand_20260923_0001","created_from_event_ids":["evt_20260923_0001"],"candidate_type":"resource_location","summary":"Nehir yakınındaki mağaradaki elmas konumu","features":{"explicit_memory_request":false,"player_named_location":false,"task_relevance":true,"contains_resource":true,"contains_chest":false,"novelty":"high","similar_record_exists":false},"policy_action":"ask_confirmation","status":"pending"}
```

## Örnek geri bildirim satırı

```json
{"schema_version":"1.0","feedback_id":"fb_20260923_0001","candidate_id":"cand_20260923_0001","policy_version":"0.1.0","split":"train","importance_label":"important","policy_action":"ask_confirmation","simulated_reward":1.0,"player_response":null,"created_at":"2026-09-23T18:00:01+03:00"}
```

Gerçek kayıtlar yazılırken her JSONL satırı tek JSON nesnesi olmalı, zaman alanları saat dilimi içeren ISO 8601 biçimini kullanmalı ve kimlikler çalışma boyunca değişmemelidir.

