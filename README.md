# Minecraft Ajanlarında Graf Hafızası ve Etkileşimli Öğrenme

Minecraft Java Edition ortamında çalışan Mineflayer tabanlı yoldaş ajanın TypeScript / Node.js kaynak kodlarını, yapılandırma şemalarını ve birim/senaryo testlerini içerir.

**Mevcut durum:** yapılandırma yükleme/doğrulama, model yanıt biçimi, temel veri ve beceri sözleşmeleri hazırdır. Mineflayer bağlantısı, görüş filtresi, beceri yürütme, Ollama istemcisi, kalıcı hafıza, M0–M2 arama, F0–F1 öğrenme ve deney koşucusu henüz uygulanmadı. Başlangıç komutu yalnızca iskeleti kontrol eder; ölçülmüş sonuç veya eğitilmiş politika yoktur.

## Kurulum

Node.js 24.x ve npm kullanın. Komutları `project` klasöründe çalıştırın:

```powershell
npm ci
Copy-Item .env.example .env
npm run check
npm run dev
```

Derlenmiş başlangıcı çalıştırmak için `npm run build`, ardından `npm start`. `.env` içindeki oyuncu, LAN portu ve Ollama model adlarını gerçek ortamınıza göre belirleyin. Minecraft sürümü `config/app.json` içinde henüz seçilmemiştir. `offline` yalnızca başlangıç LAN ayarıdır; kimlik doğrulama ihtiyacı gerçek sunucuya göre belirlenecek.

## Dosya düzeni

```text
project/
  config/                  Uygulama, deney ve ajan yapılandırmaları
    agent/                 Sistem istemi ve hafıza ödül/aday kuralları
  src/
    config/                Şemalar ve salt okunur başlangıç yükleyicisi
    domain/                Ortak kimlik, varlık, ilişki ve kanıt tipleri
    bot/                   Mineflayer bağlantısı ve oyuncu sahipliği (plan)
    observation/           Mesafe ve görüş hattı filtreleri (plan)
    conversation/          Son altı mesaj ve onay akışı (plan)
    skills/                Beş izinli beceri, iptal ve sonuç kontrolü (plan)
    llm/                   Yanıt şeması; Ollama ve embedding bağlantısı (plan)
    memory/                Aday, doğrulama, ortak kayıt güncelleme (plan)
      retrieval/           M0, M1 ve M2 (plan)
      graph/               Kanıtlı varlık-ilişki grafı (plan)
    learning/              Otomatik geri bildirim, F0/F1, eğitim (plan)
    experiments/           Ayrı deney koşucuları ve ölçümler (plan)
    storage/               Eklemeli günlük / atomik dosya işlemleri (plan)
    agent/                 Güvenlik kontrolleri ve orkestrasyon (plan)
    main.ts                Bağlantı açmayan başlangıç kontrolü
  data/
    memory/                Boş çalışma günlükleri ve eğitilmemiş politika
    datasets/              Eğitim/geliştirme/test adayları için ayrı alanlar
    snapshots/             Deneylerin ortak doğrulanmış hafıza kopyaları
    runs/                  Koşu bilgileri, sürümler ve yapılandırma özetleri
  experiments/
    scenarios/             S1–S4 taslak senaryo tanımları
    worlds/                Tekrar üretilebilir Minecraft dünya kopyaları
    answer-keys/           Yalnızca değerlendiricinin okuyacağı cevap anahtarları
  tests/                   Birim ve küçük başlangıç senaryosu kontrolleri
  docs/                    Mimari, kaynak eşlemesi ve geliştirme sırası
  output/                  Gelecekteki ham günlük ve sonuçlar
```

## Sınırlar

M0 güncel durum ve son altı mesajı kullanır. M1 ve M2 aynı doğrulanmış kayıt, embedding modeli ve 700 token bütçesini paylaşır. M2 aynı aramadan başlayıp en fazla iki ilişki adımı ilerler. S1–S4 × M0–M2 × üç tekrar = 36 **planlanan** değerlendirme; F0–F1 testi ayrıdır. Model adları ve sürümleri ön testlerden sonra sabitlenecek.

`data/memory` üst depodaki boş başlangıç dosyalarından alınmıştır. Bu klasör uygulamanın gelecekteki çalışma alanıdır; üst klasördeki dosyalar değiştirilmedi. JSONL günlükleri eklemeli olacak; güncel JSON görünümleri geçici dosya ve atomik yeniden adlandırmayla yazılacak. `policy.json` sadece eğitim komutunca değiştirilebilecek. Depolama ve eğitim komutları henüz yoktur.

Model yanıt şeması; gerçek oyuncu onayını, görüş hattını veya dayanakların doğruluğunu tek başına kanıtlamaz. Bu kontroller yürütme katmanında ayrıca uygulanmadan oyun becerileri etkinleştirilmemeli. Kaynak kodda model çıktısını çalıştıran bir yol bulunmaz.
