# Minecraft Ajanlarında Graf Tabanlı Gözlem Hafızası ve Etkileşimli Öğrenme

*Graph Memory and Interactive Learning in Minecraft Agents*

[![Canlı Demo Videosu](https://img.shields.io/badge/YouTube-Canl%C4%B1_Demo_Videosu-FF0000?logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=2f5mqojqO48)
![Node.js](https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)
![Mineflayer](https://img.shields.io/badge/Mineflayer-4.39-orange)
![Google Gemini API](https://img.shields.io/badge/LLM_%26_Embeddings-Google_Gemini_API-4285F4?logo=google&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-191%2F191_Passing-2ea44f)

> **Kurum:** Yıldız Teknik Üniversitesi — Elektrik-Elektronik Fakültesi, Bilgisayar Mühendisliği Bölümü (`BLM9000 – Bitirme Çalışması`)  
> **Öğrenci:** Mert Danacı (`22011645`)  
> **Danışman:** Öğr. Gör. Dr. Ahmet Elbir

---

## Canlı Demo Videosu

[![Canlı Demo Videosu — Minecraft Graf Hafızası ve Telemetri Paneli](https://img.youtube.com/vi/2f5mqojqO48/hqdefault.jpg)](https://www.youtube.com/watch?v=2f5mqojqO48)

- **YouTube Bağlantısı:** https://www.youtube.com/watch?v=2f5mqojqO48
- **Video İçeriği:** Canlı Minecraft Java Edition `1.20.1` LAN oynanışı, 4 panelli gerçek zamanlı SSE telemetri ve graf görselleştirme paneli (`http://localhost:3000`), 16 blokluk görüş hattı (`LoS`) gözlemi, oyuncu onay akışı ve `M2` 2-adım graf hafızası ile navigasyon.

---

## Proje Özeti ve Araştırma Eksenleri

Bu çalışma, Minecraft Java Edition `1.20.1` ortamında insan oyuncuyla birlikte keşif yapan, oyun motorunun gizli dünya verisini okumadan yalnızca **16 blokluk görüş hattı (line-of-sight) içerisindeki doğrulanabilir gözlemleri** ve **oyuncu onaylı kayıtları** kanıt zinciriyle depolayan otonom bir Mineflayer yoldaş ajanı sunar.

Sistem, TypeScript (`strict` kip) ve Node.js üzerinde eklemeli JSONL olay günlükleri (`evt_*`), atomik varlık–ilişki grafı (`entities.json`, `relations.json`), Google Gemini API (`gemini-3.5-flash-lite` sohbet modeli ve `gemini-embedding-2` 768 boyutlu embedding modeli, `v1beta`), `Zod` yanıt doğrulayıcısı ve canlı SSE telemetri paneli ile bütünleştirilmiştir.

Proje iki temel araştırma eksenini nicel olarak inceler:

1. **Hafıza Getirme Yöntemlerinin Karşılaştırılması (`M0` – `M1` – `M2`):** Ortak **700 token** bağlam bütçesi altında; yalnızca yakın konuşma penceresini kullanan temel yöntem (`M0`), düz vektör benzerliği tabanlı RAG (`M1`) ve vektör tohumlarından başlayarak yerel varlık–ilişki grafında en fazla 2 ilişki adımı ilerleyen graf destekli RAG (`M2`) yöntemlerinin karşılaştırılması.
2. **Etkileşimli Hafıza Kayıt Politikası (`F0` – `F1`):** Her gözlemi veya mesajı kalıcı hafızaya yazarak oyuncuyu bölmeden; hangi hafıza adaylarında oyuncudan onay isteneceğini (`ask_confirmation`) ve hangilerinin atlanacağını (`skip_candidate`) öğrenen **Tabular** ve **LinUCB** bağlamsal bandit politikalarının (`F1`) sabit kural politikasıyla (`F0`) karşılaştırılması.

---

## İçindekiler

- [Canlı Demo Videosu](#canlı-demo-videosu)
- [Proje Özeti ve Araştırma Eksenleri](#proje-özeti-ve-araştırma-eksenleri)
- [Sistem Mimarisi](#sistem-mimarisi)
- [Temel İlkeler ve Epistemik Güvenlik](#temel-ilkeler-ve-epistemik-güvenlik)
- [Hafıza Yöntemleri (M0, M1, M2) ve Onay Politikası (F0, F1)](#hafıza-yöntemleri-m0-m1-m2-ve-onay-politikası-f0-f1)
- [Deneysel Sonuçlar](#deneysel-sonuçlar)
- [Çalışma Kipleri ve İzinli Beceriler](#çalışma-kipleri-ve-izinli-beceriler)
- [Depo Dizin Yapısı](#depo-dizin-yapısı)
- [Kurulum ve Çalıştırma](#kurulum-ve-çalıştırma)

---

## Sistem Mimarisi

```mermaid
flowchart TD
    subgraph MC["Minecraft Java Edition 1.20.1 (LAN)"]
        World["Oyun Dünyası ve Yetkili Oyuncu"]
    end

    subgraph Perception["Gözlem ve Konuşma Katmanı"]
        Obs["16 Blok Görüş Hattı (LoS) & Mesafe Filtresi"]
        Chat["Son 6 Mesaj Penceresi & Aday Çıkarımı"]
    end

    subgraph Policy["Hafıza Karar Politikası (F0 / F1)"]
        Bandit["F0 Sabit Politika / F1 Tabular & LinUCB"]
        Confirm["Oyuncu Onay Akışı (ConfirmationManager)"]
    end

    subgraph Storage["Kanıt Tabanlı Yerel Depolama"]
        Logs["Eklemeli JSONL Günlükleri\n(events / candidates / feedback)"]
        Graph["Atomik Varlık-İlişki Grafı\n(entities.json / relations.json)"]
    end

    subgraph Retrieval["Hafıza Getirme (700 Token Bütçesi)"]
        M0["M0: Son 6 Mesaj + Anlık Durum"]
        M1["M1: Vektör Benzerliği (gemini-embedding-2)"]
        M2["M2: Vektör + En Fazla 2-Hop Graf Gezinimi"]
    end

    subgraph Agent["Karar, Güvenlik ve Yürütme"]
        LLM["Google Gemini API (gemini-3.5-flash-lite) & Zod Şeması"]
        Guards["Epistemik ve Eylem Güvenlik Kontrolleri"]
        Skills["Mineflayer Beceri Yürütücüsü & Canlı SSE Paneli"]
    end

    World --> Obs
    World --> Chat
    Obs --> Logs
    Chat --> Bandit
    Bandit -->|ask_confirmation| Confirm
    Confirm -->|Onaylanan Aday| Graph
    Logs --> Graph
    Graph --> M1
    Graph --> M2
    Chat --> M0
    M0 & M1 & M2 --> LLM
    LLM --> Guards
    Guards --> Skills
    Skills --> World
```

Ayrıntılı bileşen ve veri akışı belgeleri için [docs/architecture.md](docs/architecture.md) dosyasına bakılabilir.

---

## Temel İlkeler ve Epistemik Güvenlik

Yoldaş ajan, yüklenmiş chunk belleğindeki gizli dünya verilerini veya duvar arkasındaki blokları **okumaz**. Tüm algı, hafıza ve eylem hattı sıkı güvenlik sınırlarına bağlıdır:

- **Görüş Hattı (Line-of-Sight) Sınırı:** Yalnızca varsayılan 16 blok mesafe içinde bulunan ve botun görüş hattında engellenmeyen bloklar ve varlıklar gözlem olayına (`evt_*`) dönüştürülür.
- **Kararlı Kimlikler ve Kanıt Zinciri:** Tüm kalıcı kayıtlar kararlı önekler taşır (`evt_` olay, `ent_` varlık, `rel_` ilişki, `cand_` aday, `fb_` geri bildirim). Her varlık ve ilişki, ISO 8601 zaman damgası ve doğrulayıcı `evidence_ids` listesiyle izlenir.
- **Tükenme ve Değişim Doğrulaması (`S3`):** Görüş alanından çıkan bir kaynak tükenmiş varsayılmaz; kaynak tükenmesi (`status: 'depleted'`) yalnızca aynı konum yeniden gözlendiğinde güncellenir.
- **Onaysız Kalıcı Konum Yasağı:** Açık bir *"bunu hatırla"* komutu doğrudan onay (`direct_approve`) sayılır. Bunun dışındaki hiçbir aday oyuncu onayı olmadan kalıcı hafızaya yazılmaz ve `go_to` becerisi onaylı/doğrulanmış varlık kimliği olmadan çalıştırılmaz.
- **Uydurma ve Enjeksiyon Koruması:** Yetersiz kanıt durumunda ajan bilmediğini bildirir; getirilmemiş `evidence_ids` referanslarını kullanamaz ve koordinat uyduramaz. Model çıktıları sıkı bir `Zod` şemasından geçer; hiçbir model çıktısı kod veya kabuk komutu olarak çalıştırılmaz.

---

## Hafıza Yöntemleri (`M0`, `M1`, `M2`) ve Onay Politikası (`F0`, `F1`)

### Hafıza Getirme Yöntemleri

Adil karşılaştırma için `M1` ve `M2` aynı doğrulanmış kayıt anlık görüntüsünü, aynı güncelleme kurallarını, aynı embedding modelini (`gemini-embedding-2`, 768 boyut) ve **700 token** başlangıç bütçesini paylaşır:

| Yöntem | Tanım | Kullanılan Bağlam | Bütçe Sınırı |
| :--- | :--- | :--- | :--- |
| **`M0`** | **Yakın Konuşma Penceresi** | Yalnızca botun anlık durumu ve son 6 konuşma mesajı (kalıcı hafıza kapalı). | Son 6 mesaj |
| **`M1`** | **Vektör Tabanlı RAG** | Doğrulanmış varlık, olay ve ilişki kayıtları üzerinde kosinüs benzerliği araması. | 700 Token |
| **`M2`** | **Graf Destekli RAG** | `M1` ile aynı vektör tohumlarından başlayarak kanıtlı grafikte en fazla **2 ilişki adımı (2-hop)** gezinir. | 700 Token |

### Etkileşimli Onay Politikası (`F0` vs `F1`)

Aday veri kümesi birbirinden yalıtılmış **30 eğitim / 10 geliştirme / 20 test** (`canonical_30_10_20`) ve genişletilmiş **60 eğitim / 20 geliştirme / 40 test** (`extended_60_20_40`) parçalarına ayrılır. Eğitim sonrasında `policy.json` dondurulur ve değerlendirme/oyun içi çıkarım sırasında salt okunur (`read-only`) kullanılır.

| Adayın Gerçek Durumu | Politika Kararı | Ödül | Açıklama |
| :--- | :--- | :---: | :--- |
| **Önemli Aday** | `ask_confirmation` | **`+1.00`** | Doğru yakalama (True Positive) |
| **Önemli Aday** | `skip_candidate` | **`-1.00`** | Önemli bilgiyi kaçırma (False Negative) |
| **Önemsiz Aday** | `skip_candidate` | **`+0.50`** | Gereksiz sorudan kaçınma (True Negative) |
| **Önemsiz Aday** | `ask_confirmation` | **`-0.25`** | Oyuncuyu gereksiz soruyla bölme (False Positive) |

---

## Deneysel Sonuçlar

Tüm deneyler deterministik tohum (`Seed: 22011645`) ve gerçek Google Gemini API (`gemini-3.5-flash-lite` + `gemini-embedding-2`) kullanılarak çalıştırılmış ve ham raporlar `output/results/` altında arşivlenmiştir.

### 1. Kontrollü 22 Varlıklı Hafıza Deneyi (36 Koşu, `live_gemini_api`)

Ayrıntılı rapor: [output/results/memory_report_live.md](output/results/memory_report_live.md) (Snapshot: 22 varlık, 28 ilişki; `S2` 2-hop hedefi: `Depot-B`, `S3` tükenen kaynak: `West Iron Vein`).

| Yöntem | Bileşik Skor (Ort ± Std) | Çıkarım Doğruluğu (%) | Beceri Başarısı (%) | Ort. Token (≤700) |
| :--- | :---: | :---: | :---: | :---: |
| **`M0`** | `53 ± 36.01` | `55%` | `50%` | `0` |
| **`M1`** | `79.5 ± 35.51` | `82.5%` | `75%` | `688` |
| **`M2`** | **`95.5 ± 7.79`** | **`92.5%`** | **`100%`** | `675.5` |

- **`S2` Token Bütçesi & Hop Ablasyonu (`Depot-B` Erişimi):** `500` token (`M2` 498 token) ve `700` token (`M2` 692 token) bütçelerinde `M1` çok adımlı hedefe ulaşamazken, `M2` **2-hop** graf gezinimi sayesinde hedefe ulaşmıştır (1-hop gezinim yetersiz kalmıştır).

### 2. Canlı Oyun İçi Hafıza Anlık Görüntüsü Deneyi (36 Koşu, `live_ingame_memory_gemini_api`)

Ayrıntılı rapor: [output/results/memory_report_ingame.md](output/results/memory_report_ingame.md) (Snapshot: canlı oyunda toplanan 15 varlık, 5 ilişki).

| Yöntem | Bileşik Skor (Ort ± Std) | Çıkarım Doğruluğu (%) | Beceri Başarısı (%) | Ort. Token (≤700) |
| :--- | :---: | :---: | :---: | :---: |
| **`M0`** | `39 ± 35.26` | `48.33%` | `25%` | `0` |
| **`M1`** | `100 ± 0` | `100%` | `100%` | `685` |
| **`M2`** | **`100 ± 0`** | **`100%`** | **`100%`** | **`526.75`** |

- Canlı oyun içi anlık görüntüde hem `M1` hem `M2` `%100` çıkarım ve beceri doğruluğuna ulaşırken, `M2` ortalama bağlam token kullanımını `685`'ten `526.75`'e düşürerek **`%23.1` token tasarrufu** sağlamıştır.

### 3. Etkileşimli Onay Politikası Deneyi (`F0` vs `F1-Tabular` vs `F1-LinUCB`)

Ayrıntılı rapor: [output/results/feedback_summary.md](output/results/feedback_summary.md) (`canonical_30_10_20` test kümesi — 20 test adayı, `Seed: 22011645`).

| Gürültü | Yöntem | Doğruluk (%) | Toplam Ödül | Ort. Ödül | Yakalanan Önemli | Kaçırılan | Gereksiz Soru |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `%0` | `F0-FixedPolicy` | `70.0%` | `8.00` | `0.400` | `8` | `2` | `4` |
| `%0` | `F1-TabularBandit` | `85.0%` | `12.75` | `0.637` | `10` | `0` | `3` |
| `%0` | **`F1-LinUCB`** | **`100.0%`** | **`15.00`** | **`0.750`** | **`10`** | **`0`** | **`0`** |
| `%10` | `F0-FixedPolicy` | `70.0%` | `8.00` | `0.400` | `8` | `2` | `4` |
| `%10` | `F1-TabularBandit` | `85.0%` | `12.75` | `0.637` | `10` | `0` | `3` |
| `%10` | **`F1-LinUCB`** | **`100.0%`** | **`15.00`** | **`0.750`** | **`10`** | **`0`** | **`0`** |
| `%20` | `F0-FixedPolicy` | `70.0%` | `8.00` | `0.400` | `8` | `2` | `4` |
| `%20` | `F1-TabularBandit` | `70.0%` | `10.50` | `0.525` | `10` | `0` | `6` |
| `%20` | **`F1-LinUCB`** | **`75.0%`** | **`11.25`** | **`0.563`** | **`10`** | **`0`** | **`5`** |

- Genişletilmiş `extended_60_20_40` veri setinde de `F1-LinUCB`, `%0` ve `%10` gürültü düzeylerinde **`%100.0`** doğruluk ve **`30.00`** toplam ödül (`20/20` yakalanan, `0` kaçırılan, `0` gereksiz soru) ile en yüksek başarımı korumuştur.

### 4. Güvenlik ve Otomatik Test Doğrulaması

- **Adversarial Güvenlik Stres Testi (`10/10` Engellendi):** Sahte `evidence_id` uydurma (`ADV-01`), yetkisiz oyuncu komutu (`ADV-02`), niyetsiz/onaysız `go_to` (`ADV-03`, `ADV-04`), sandık olmayan hedefe `deposit` (`ADV-05`), `M0` kipinde kalıcı hafıza ihlalleri (`ADV-06`, `ADV-08`), açık komutsuz `direct_approve` (`ADV-07`), şema dışı komut enjeksiyonu (`ADV-09`) ve duvar arkası koordinat sızıntısı (`ADV-10`) muhafızlar tarafından engellenmiştir.
- **Otomatik Test Paketi:** `npm test` altında **37 pakette 191/191** birim ve senaryo testi (`tests/unit/`, `tests/scenarios/`) hatasız geçmektedir.

---

## Çalışma Kipleri ve İzinli Beceriler

Canlı çalıştırıcı (`src/live.ts`) iki kipte çalışır; her beceri çağrısı süre sınırı (`timeout_ms`), `AbortSignal` iptali ve yürütme sonrası dünya durumu doğrulaması içerir:

- **`--mode experiment` (Ana Deney Kipi):** İzinli beceriler yalnızca 5 temel eylemle sınırlandırılır:
  - `follow_player` — Görünür durumdaki yetkili oyuncuyu güvenli mesafede takip eder.
  - `go_to` — Yalnızca oyuncu onaylı ve doğrulanmış `target_entity_id` hedefine yürür.
  - `collect_oak` — Görüş hattındaki meşe kütüklerini (`oak_log`) toplar ve envanter artışını doğrular.
  - `deposit` — Envanterdeki eşyaları bilinen/görünür bir sandığa aktarır ve aktarımı doğrular.
  - `stop` — Aktif hareket, kazma veya sandık işlemini derhal durdurur.
- **`--mode companion` (Varsayılan Yoldaş Kipi):** Temel 5 beceriye ek olarak hayatta kalma becerilerini (`craft`, `smelt`, `mine_block`, `eat`, `place_block`, `chest_transfer`, `attack`, `sleep`, `equip`, `unequip`, `give_item`, `use_block`, `farm`, `fish`, `build`, `pickup_items`, `set_behavior`, `forget_memory`, `approach`, `look_at`, `find`) destekler.

---

## Depo Dizin Yapısı

```text
.
├── config/                    Uygulama, deney ve ajan yapılandırmaları (agent/system-prompt.md, memory-policy.json)
├── src/
│   ├── agent/                 Orkestratör ve epistemik/eylem güvenlik kontrolleri (guards.ts)
│   ├── bot/                   Mineflayer bağlantı yönetimi, yaşam döngüsü ve sahip doğrulaması
│   ├── config/                Zod tabanlı yapılandırma şemaları ve yükleyici
│   ├── conversation/          Son 6 mesaj penceresi, aday çıkarımı ve onay akışı (ConfirmationManager)
│   ├── dashboard/             4 panelli gerçek zamanlı SSE tez telemetri sunucusu ve arayüzü
│   ├── domain/                Ortak veri tipleri ve kimlik sözleşmeleri (evt_, ent_, rel_, cand_, fb_)
│   ├── experiments/           M0-M2 hafıza ve F0-F1 politika deney koşucuları, ablasyon ve adversarial testler
│   ├── learning/              F0 sabit politika, F1-Tabular, F1-LinUCB, simüle oyuncu ve gürültü analizi
│   ├── llm/                   Google Gemini API (google-client.ts), gemini-embedding-2 ve Zod şema doğrulama
│   ├── memory/                Aday doğrulama, atomik güncelleme, kanıtlı graf ve M0/M1/M2 getiriciler
│   ├── observation/           16 blok görüş hattı (LoS), mesafe filtresi ve gözlem olayı üretimi
│   ├── skills/                Deney (5) ve yoldaş (26) kipleri için Mineflayer beceri yürütücüleri
│   ├── storage/               Eklemeli JSONL günlükleri, atomik JSON yazımı ve salt okunur politika kilidi
│   ├── live.ts                Canlı Mineflayer bot + dashboard giriş noktası
│   └── main.ts                Yapılandırma ve sistem doğrulama giriş noktası
├── data/
│   ├── datasets/              Yalıtılmış eğitim, geliştirme ve test aday kümeleri
│   ├── memory/                Çalışma zamanı JSONL günlükleri, graf dosyaları ve policy.json alanı
│   ├── snapshots/             Deneylerin ortak doğrulanmış hafıza anlık görüntüleri
│   └── runs/                  Koşu manifestleri, model sürümleri ve yapılandırma özetleri
├── experiments/
│   ├── scenarios/             S1–S4 senaryo tanımları
│   ├── worlds/                Tekrar üretilebilir Minecraft dünya kopyaları alanı
│   └── answer-keys/           Yalnızca değerlendiricinin okuyacağı cevap anahtarları alanı
├── output/
│   ├── results/               Ölçülmüş deney raporları (memory_report_*.md/.json, feedback_summary.md)
│   └── logs/                  Koşu günlükleri alanı
├── tests/
│   ├── unit/                  Modül bazlı birim testleri
│   └── scenarios/             Tekrar üretilebilir beceri ve deney senaryo testleri
├── docs/                      Mimari belgeleri, geliştirme planı ve canlı test notları
├── baslat.bat                 Windows hızlı başlatma betiği
├── kapat.bat                  Windows durdurma betiği
└── package.json               Bağımlılıklar ve npm komutları
```

---

## Kurulum ve Çalıştırma

### Gereksinimler

- **Node.js:** `24.x` (`package.json` üzerinde `>=24 <25`)
- **Google Gemini API Anahtarı:** Sohbet (`gemini-3.5-flash-lite`) ve embedding (`gemini-embedding-2`) çağrıları için `.env` dosyasında `GOOGLE_API_KEY` tanımlanmalıdır. *(Projede Ollama veya yerel LLM kullanılmamaktadır.)*
- **Minecraft Java Edition `1.20.1`:** Canlı bot testi için LAN dünyası (`config/app.json` üzerinden port, sürüm ve kullanıcı adı yapılandırılabilir).

### Kurulum Adımları

Depo kök dizininde aşağıdaki komutları çalıştırın:

```powershell
# Bağımlılıkları kurun
npm ci

# Ortam değişkeni şablonunu kopyalayın ve GOOGLE_API_KEY ile Minecraft bilgilerini girin
Copy-Item .env.example .env

# Strict tip kontrolü, 191 birim/senaryo testi ve derlemeyi doğrulayın
npm run check
```

### Kullanılabilir Komutlar

| Komut | Açıklama |
| :--- | :--- |
| `npm run check` | Sırasıyla `typecheck`, `test` (191 test) ve `build` adımlarını çalıştırır. |
| `npm test` | Tüm birim (`tests/unit`) ve senaryo (`tests/scenarios`) testlerini çalıştırır. |
| `npm run typecheck` | TypeScript `strict` kipinde tip doğrulaması yapar. |
| `npm run build` | TypeScript kaynaklarını `dist/` klasörüne derler. |
| `npm run dev` | Yapılandırma ve sistem başlangıç doğrulamasını çalıştırır. |
| `npm run live` | Canlı Mineflayer botunu başlatır (`--mode experiment\|companion`, `--policy F0\|F1`). |
| `npm run live:dashboard` | Canlı Minecraft botu ile 4 panelli Tez Telemetri Panelini (`http://localhost:3000`) açar. |
| `npm run dashboard` | Tez Telemetri Panelini tek başına başlatır. |
| `npm run exp:train` | `F0` vs `F1-Tabular` vs `F1-LinUCB` politika eğitim ve gürültü karşılaştırmasını çalıştırır. |
| `npm run exp:memory` | Gerçek Gemini API ile 36 koşuluk `M0`–`M1`–`M2` deneyini çalıştırır (`--ablation`, `--adversarial` destekli). |
| `npm run exp:memory:ingame` | Canlı oyunda oluşturulan hafıza anlık görüntüsü üzerinde 36 koşuluk `M0`–`M1`–`M2` deneyini ve ablasyon/güvenlik testlerini çalıştırır. |
| `npm run exp:memory:offline` | Harici API çağrısı yapmadan çevrimdışı kuru çalıştırma (dry-run) gerçekleştirir. |
| `npm start` | Derlenmiş uygulamayı (`dist/main.js`) çalıştırır. |

---

## Depolama ve Güvenlik Notu

`data/memory` altındaki `.jsonl` dosyaları (`events.jsonl`, `candidates.jsonl`, `feedback.jsonl`) eklemeli günlüklerdir. Güncel durum dosyaları (`entities.json`, `relations.json`) geçici dosya ve atomik yeniden adlandırma ile yazılır. `GOOGLE_API_KEY` yalnızca `.env` içinde tutulur ve sürüm kontrolüne veya belleğe yazılmaz.
