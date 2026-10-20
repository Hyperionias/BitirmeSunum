# Mineflayer bağlantısı ve yaşam döngüsü

Uygulanan modüller:
- `owner.ts`: Tek yetkili oyuncu doğrulama fonksiyonu (`isAuthorizedPlayer`) ve `UnauthorizedPlayerError` sınıfı.
- `connection.ts`: Mineflayer `createBot` fabrikası ve testlerde mock enjeksiyonunu destekleyen `createBotConnection` sarmalayıcısı.
- `lifecycle.ts`: Beceri yaşam döngüsü (`AbortController`, zaman aşımı `timeout_ms` ve güvenli `stopBot`).

Birim testleri `tests/unit/bot-lifecycle.test.ts` içinde doğrulanmıştır.
