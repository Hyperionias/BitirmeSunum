# Geliştirme sırası ve kabul kontrolleri

Bu liste planı gösterir; tamamlanan oyun özelliklerini göstermez.

1. **Başlangıç iskeleti:** bağımlılık kilidi, strict TypeScript, yapılandırma ve yanıt şeması. Mevcut kontroller bu aşamayla sınırlıdır.
2. **Mineflayer ve beceriler:** tek oyuncu sahipliği, bağlantı, önce `stop`, sonra takip/gitme/toplama/bırakma. İptal, süre aşımı ve gerçek sonuç denetlenmeli.
3. **Gözlem ve kayıt:** 16 blok başlangıç sınırı, görüş hattı, eklemeli olay günlüğü. Duvar arkasındaki cevher kayda girmemeli; görüş dışına çıkmak tükenme sayılmamalı.
4. **Aday ve onay:** konuşma filtresi, özellik çıkarımı, gerçek oyuncu onayı. Açık hatırlama doğrudan onay; diğer adayda yalnızca sor/atla. Onaysız kalıcı konum ve `go_to` engellenmeli.
5. **Gemini API ve M0:** süre sınırı, iptal, şemalı çıktı, getirilmiş dayanak denetimi. M0 yalnızca güncel durum ve son altı mesajı görmeli.
6. **M1, graf ve M2:** ortak doğrulama/güncelleme, embedding, metin arama, en fazla iki adım ilişki tarama. İki yöntemde aynı veri, model ve 700 token sınırı denetlenmeli.
7. **F0/F1:** 30 eğitim, 10 geliştirme, 20 test adayı; kaynak olay bazında ayrım; yalnızca eğitim komutuyla politika yazımı. Testte politika dondurulmalı ve değişmemeli.
8. **Deney koşucusu:** S1–S4 × üç yöntem × üç tekrar; ayrı F0/F1 testi. Dünyalar/anlık görüntüler sıfırlanmalı, sürümler ve tohumlar kaydedilmeli. Ön testler ana sonuçlara katılmamalı.
9. **Analiz ve teslim:** doğruluk, dayanak, görev başarısı, hata, süre, token ve işlem yükü; politika için yakalama/kaçırma/gereksiz soru/ödül. Ölçülmeyen sonuçlar yazılmamalı.

Deney davranışını etkileyen her uygulama değişikliğinde anlamlı birim testi ve küçük tekrar üretilebilir senaryo testi eklenecek. Mevcut başlangıç senaryosu oyun testi veya ana deney değildir.
