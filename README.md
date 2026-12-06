# Minecraft Ajanlarında Graf Hafızası ve Etkileşimli Öğrenme — Uygulama Paketi

Minecraft Java Edition ortamında çalışan Mineflayer tabanlı yoldaş ajanın TypeScript / Node.js kaynak kodlarını, yapılandırma şemalarını ve birim/senaryo testlerini içerir.

**Mevcut durum:** Yapılandırma yükleme/doğrulama, Mineflayer bağlantı ve yaşam döngüsü yönetimi, görüş hattı (`LoS`) filtresi, konuşma ve oyuncu onay akışı, çift kip (`--mode experiment` 5 beceri / `--mode companion` 26 beceri), Google Cloud API (`gemini-3.5-flash-lite` + `gemini-embedding-2` 768 boyut) istemcisi ve şema doğrulayıcı, eklemeli JSONL / atomik JSON depolama katmanı, `M0`–`M1`–`M2` hafıza getirme yöntemleri, `F0`–`F1` (**Tabular** ve **LinUCB**) bağlamsal bandit öğrenme modülü, 4 panelli canlı tez dashboard'ı ve deney CLI'ları (`exp:train`, `exp:memory`, `exp:memory:offline`) uygulanmıştır. Canlı oyun koşularına ve gerçek Gemini API'ye dayalı nihai deney ölçümleri `npm run exp:memory` ile alınmaya hazırdır.

## Kurulum

Node.js 24.x ve npm kullanın. Komutları `project` klasöründe çalıştırın:

```powershell
npm ci
Copy-Item .env.example .env
npm run check
npm run dev
```

Derlenmiş başlangıcı çalıştırmak için `npm run build`, ardından `npm start`. `.env` içindeki oyuncu, LAN portu ve `GOOGLE_API_KEY` yapılandırmasını gerçek ortamınıza göre belirleyin. Minecraft sürümü `config/app.json` içinde seçilebilir. `offline` yalnızca başlangıç LAN ayarıdır; kimlik doğrulama ihtiyacı gerçek sunucuya göre belirlenecek.

## Dosya düzeni

```text
project/
  config/                  Uygulama, deney ve ajan yapılandırmaları
    agent/                 Sistem istemi ve hafıza ödül/aday kuralları
  src/
    config/                Şemalar ve salt okunur başlangıç yükleyicisi
    domain/                Ortak kimlik, varlık, ilişki ve kanıt tipleri
    bot/                   Mineflayer bağlantısı, yaşam döngüsü ve oyuncu sahipliği
    observation/           Mesafe ve görüş hattı (LoS) filtreleri
    conversation/          Son altı mesaj, aday çıkarımı ve onay akışı
    skills/                Beş izinli beceri, iptal ve sonuç kontrolü
    llm/                   Yanıt şeması, doğrulayıcı, Google Gemini ve embedding bağlantısı
    memory/                Aday, doğrulama ve ortak kayıt güncelleme
      retrieval/           M0, M1 ve M2 hafıza getirme modülleri
      graph/               Kanıtlı varlık-ilişki grafı ve 2-adım gezinim
    learning/              Otomatik geri bildirim, F0/F1 ve bağlamsal bandit eğitimi
    experiments/           Ayrı deney koşucuları ve metrik hesaplamaları
    storage/               Eklemeli JSONL günlükleri ve atomik JSON işlemleri
    agent/                 Güvenlik kontrolleri (guards) ve orkestrasyon
    main.ts                Yapılandırma ve sistem doğrulama giriş noktası
  data/
    memory/                Çalışma günlükleri ve politika dosyası
    datasets/              Eğitim/geliştirme/test adayları için ayrı alanlar
    snapshots/             Deneylerin ortak doğrulanmış hafıza kopyaları
    runs/                  Koşu bilgileri, sürümler ve yapılandırma özetleri
  experiments/
    scenarios/             S1–S4 senaryo tanımları
    worlds/                Tekrar üretilebilir Minecraft dünya kopyaları
    answer-keys/           Yalnızca değerlendiricinin okuyacağı cevap anahtarları
  tests/                   Birim ve tekrar üretilebilir senaryo testleri
  docs/                    Mimari, kaynak eşlemesi ve geliştirme sırası
  output/                  Ham günlük ve sonuç çıktıları
```

## Sınırlar

M0 güncel durum ve son altı mesajı kullanır. M1 ve M2 aynı doğrulanmış kayıt, embedding modeli ve 700 token bütçesini paylaşır. M2 aynı aramadan başlayıp en fazla iki ilişki adımı ilerler. S1–S4 × M0–M2 × üç tekrar = 36 **planlanan** değerlendirme; F0–F1 testi ayrıdır. Model adları ve sürümleri ön testlerden sonra sabitlenecek.

`data/memory` çalışma alanı içindeki JSONL günlükleri eklemeli olarak yazılır; güncel JSON görünümleri geçici dosya ve atomik yeniden adlandırmayla güncellenir. `policy.json` sadece eğitim komutunca değiştirilir; çıkarım ve değerlendirme sırasında salt okunurdur. Kaynak kodda model çıktısını kod veya kabuk komutu olarak çalıştıran bir yol bulunmaz.
