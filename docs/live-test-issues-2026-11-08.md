# Canlı oyun testi: karşılaşılan sorunlar ve çözümler

Tarih: 2026-11-08T21:40:00+03:00
Ortam: Minecraft Java 1.20.1 LAN dünyası, yetkili oyuncu HyperionMert, bot MemoryCompanion, Gemini (gemini-3.5-flash-lite), M2 graf hafızası.
Kaynak: Canlı test oturumu; oyun içi sohbet ekran görüntüleri ve dashboard kayıtları.

> Tüm düzeltmeler birim testleri ve `npm run check` ile doğrulandı (son durum 179/179 test). Aksi belirtilmedikçe her düzeltme **oyun içinde ayrıca test edilmedi**; oyuncunun sonraki denemeleri bazı düzeltmelerin çalıştığını gösterdi (aşağıda belirtildi).

## Özet tablo

| # | Belirti (oyunda görülen) | Kök neden | Çözüm | Durum |
|---|---|---|---|---|
| 1 | "make a axe with that woods" → bot "Graph Memory'e kaydedeyim mi?" diye sordu | Aday çıkarıcı "woods" kelimesini kaynak saydı; "make/craft" eylem fiili olarak tanınmıyordu | Eylem fiilleri genişletildi; craft komutları hafıza adayı üretmiyor | Düzeltildi |
| 2 | "I cannot craft items" | Bot yalnızca 5 deney becerisine sahipti | `craft` becerisi (özyinelemeli tarif çözümü, tezgah üretip yerleştirme) | Oyunda çalıştı (sandık üretildi) |
| 3 | `/gamemode` geri bildirimi ("Set own game mode to Survival Mode") dashboard'da oyuncu girdisi olarak göründü | `chat` olayı sistem/komut mesajlarını da oyuncu sohbeti gibi iletiyordu | `translate` türüne göre filtre | Düzeltildi |
| 3b | Filtreden sonra bot hiçbir komuta cevap vermedi | İlk filtre yalnızca `chat.type.text` kabul ediyordu; aşırı sıkıydı | Yalnızca `chat.type.admin/announcement`, `commands.*`, `gameMode.*` elendi; her sohbet olayı loglanıyor | Düzeltildi |
| 4 | Bot her yeniden başlatmada creative modda | LAN dünyası bağlanan oyuncuya kendi oyun modunu dayatıyor | Spawn ve `game` olayında `/gamemode survival` | Oyunda çalıştı |
| 5 | "take that log which im looking" → yanlış/rasgele kütük | Oyuncunun baktığı blok bilinmiyordu | Oyuncunun bakış yönünden ışın izleme (raycast) + `mine_block` | Oyunda çalıştı (1 oak_log kazıldı) |
| 6 | Fırın işleri yapılamıyordu | Beceri yoktu | `smelt` (girdi, yakıt, fırın hazırlama) | Düzeltildi |
| 7 | Envanterde 8 kütük varken balta için ağaç kesmeye gitti (2 kez) | (a) Bir tarif sessizce başarısız olunca başka odun türünün tarifine geçip o türü kesmeye gidiyordu. (b) Malzeme sayımı: çubuk üretimi tahtaları, tezgah üretimi de kalan tahtaları tüketiyordu → baltaya tahta kalmıyordu | (a) Elde odun varsa yalnızca o türün tarifleri. (b) Tezgah önce hazırlanıyor, tüm malzemeler aynı anda hazır olana kadar tekrar kontrol, craft öncesi tezgaha dönüş, `[Craft]` logları | Oyunda çalıştı (tezgah + sandık) |
| 8 | "you have log enough already dont take those logs" → "Collecting 16 wood log(s)!" | Anahtar kelime (regex) kuralları Gemini'nin kararını eziyordu ("take" + "logs" = topla) | Eylemi Gemini seçiyor; regex yalnızca model hatasında yedek; olumsuzluk kontrolü | Oyunda çalıştı ("I won't cut down any more trees") |
| 9 | "lead me" → bot oyuncuyu takip etti | "lead" gitme fiili tanınmıyordu; Gemini takip seçti | "lead/take/guide/bring/show me" = `go_to`; istemde kural | Düzeltildi |
| 10 | "lead me to your house" → hafıza kaydı sorusu | "house" yer kelimesi olduğu için aday üretildi, Gemini'ye hiç gitmedi | Açık "remember" yoksa yalnızca bulunulan yer hakkındaki cümleler (this/here/there) aday | Düzeltildi |
| 11 | "your house" kayıtlı "main base"e eşleşmiyordu; eşleşme yoksa en son kaydedilen yer seçiliyordu | Ad eşleşmesi yalnızca kelime örtüşmesiydi; güvensiz geri dönüş | Eş anlamlı grupları (home/house/base/camp…); eşleşme yoksa hedef tahmin edilmiyor | Düzeltildi |
| 12 | Graf hafızası kirlendi: 12 kaydın 11'i komut/şikâyet cümlesi | #1, #10 ve oyuncunun soruya refleks "yes" demesi | Hafıza temizlendi (1 varlık kaldı, 55 ilişki silindi) | Yapıldı |
| 13 | Hafıza sorusuna "no" deyince asıl komut hiç çalışmadı | Onay akışı yanıtı işleyip turu bitiriyordu | Onay/ret sonrası asıl mesaj komut olarak yeniden işleniyor | Düzeltildi |
| 14 | "place" → "I cannot place blocks" | Beceri yoktu | `place_block` (baktığı yüzeye; yoksa üretir) | Oyunda çalıştı (sandık yerleştirildi) |
| 15 | "place in the chest all your items" → "yalnızca odun bırakabilirim" | `deposit` deney becerisi yalnızca odun + hafızada onaylı sandık | Genel `chest_transfer` (herhangi eşya, baktığı/en yakın sandık, koy/al); `deposit` deney için korundu | Düzeltildi |
| 16 | "wear armors in the chest" → "Chest has no all" | En yakın (boş) sandık açılıyordu | Alırken yakındaki 6 sandık sırayla aranıyor; `item: "armor"` | Düzeltildi |
| 17 | "wear all armors" → her komutta tek parça giydi | Her turda tek eylem | `equip item:"armor"` (tüm yuvalar) + çok adımlı plan (`next_steps`, en fazla 5) | Düzeltildi |
| 18 | "take off your armor" → "No air in inventory", ardından zırhları tekrar giyip "çıkardım" dedi | Çıkarma becerisi yoktu; Gemini en yakın beceriyi (`equip`) yanlış kullandı | `unequip` becerisi; "air" reddi; istemde dürüstlük kuralı | Düzeltildi |
| 19 | "drop" → "I have no items to give" | Giyili zırh envanterde sayılmıyor | İstemde: önce `unequip`, sonra `give_item` (plan) | Düzeltildi |
| 20 | `eat` çalışmadı | Beceri yoktu | `eat` + arka planda otomatik yeme | Düzeltildi |
| 21 | "this place where i am standing is your house" → kayıt sorusu gelmedi, bot "I've noted…" dedi ama hiçbir şey kaydedilmedi | Cümledeki "where" yüzünden soru sanıldı, aday oluşmadı; Gemini kaydetmediği halde kaydettiğini söyledi | Soru tespiti yalnızca "?" veya cümle başı soru kelimesi; istemde "hafızaya kaydettim deme" kuralı | Düzeltildi |
| 22 | "forget your house", "remove from memory everything" → yapamıyorum | Hafızadan silme yoktu | `forget_memory` (tümü veya tek kayıt; ilişkiler ve embedding'ler de silinir) | Düzeltildi |
| 23 | "go to your house" eski eve gitti; varlık adı ham cümleydi ("remember this is our main base") | Aynı türden yeni yer eskisini güncellemiyordu; ad temizlenmiyordu | Aynı türde (ev/üs/kamp…) yeni onaylı yer eskisinin yerine geçer; varlık adı cümleden çıkarılır ("our main base") | Düzeltildi |
| 24 | "go inside your house and close the doors" → eve yaklaştı ama girmedi; kapı adımı "I cannot see the block you are looking at" | `go_to` 4 blok yakınlıkta duruyordu; `use_block` yalnızca oyuncunun baktığı bloğu kullanabiliyordu, plan adımında bakış bilgisi yok | Varış toleransı 2 blok; `use_block` artık blok türüyle (door/gate/lever/button…), istenen durumla (open/close) ve `all` ile botun çevresinde arıyor | Düzeltildi |
| 25 | Kullanıcı: "etrafı tanıyıp dediğimi yapabilmeli" | Model yalnızca envanter, bakılan blok ve canlıları görüyordu; kapı/yatak/sandık gibi çevre blokları ve içeride/dışarıda bilgisi yoktu; görülen bir şeye yürüme becerisi yoktu (`go_to` yalnızca hafızadaki yerler) | Her komutta 12 blok içindeki önemli bloklar (kategori, sayı, en yakın konumlar, pusula yönü) ve çatı altı tespiti modele veriliyor; `approach` becerisi (algılanan blok türü, bakılan blok veya oyuncu) | Düzeltildi |
| 26 | "look at me" → "I'm looking at you!" ama hiçbir şey yapmadı | Bakma becerisi yoktu; model eylem olmadan eylem yapmış gibi cevap verdi | `look_at` becerisi; istemde "eylem yoksa yaptım deme" kuralı | Düzeltildi |
| 27 | "eat enchanted golden apple" → yedi ama "could not be verified" | Açlık barı doluydu; envanter güncellemesi `consume` sonrasında geç geliyordu | Doğrulama 1 saniyeye kadar güncellemeyi bekliyor | Düzeltildi |
| 28 | İlk "go inside your house…" denemesi 3.16 > 2 blok hatasıyla durdu (ikinci deneme başarılı) | #24'te varış toleransı 2'ye indirilmişti; kapı/duvar yüzünden tam varılamadı | Tolerans 3 blok | Düzeltildi |
| 29 | "and keep looking" → "I am keeping my gaze on you" ama yalnızca bir kez baktı | `look_at` tek seferlikti; model sürekli izlemeyi vaat etti | `look_at` için `keep: true`: oyuncunun başını sürekli takip eder; yeni komut veya stop ile biter | Düzeltildi |
| 30 | "found us a cave" → "yes" sonrası yanıt iki kez kaydettiğini söyledi; soru ham cümleyi gösterdi | #13'teki ertelenmiş komut her mesajı yeniden çalıştırıyordu (ifade cümleleri dahil); soru `summary` gösteriyordu | Yalnızca emir kipindeki istekler yeniden çalıştırılıyor; soru temizlenmiş varlık adını gösteriyor | Düzeltildi |
| 31 | (Kod incelemesinde bulundu) `unequip`, `forget_memory`, `approach`, `look_at` argümanları Gemini kararından sonra siliniyordu | Argüman normalizasyon zincirinin son `else` dalı bilinmeyen eylemlerin argümanlarını `{}` yapıyordu | Bu eylemler için argümanlar korunuyor (şema ve beceri doğruluyor) | Düzeltildi |
| 32 | "found us a cave" (kastedilen: "find us a cave") → bot mağara aramadı, oyuncunun durduğu yeri "cave" adıyla hafızaya kaydetti | Arama/keşif becerisi yoktu; Gemini aday tespiti yazım hatalı isteği bilgi cümlesi sandı ve konum olarak oyuncunun konumunu kullandı | `find` becerisi (mağara=cave_air, köy, su, ağaç, maden, blok id, mob; görünmüyorsa 32 blokluk adımlarla spiral keşif, sonra hedefe yürür; kaydetmez); aday tespit istemine "yazım hatalı istekler aday değildir" kuralı | Düzeltildi |

Oyunda doğrulananlar (22:10): `look_at` oyuncuya baktı; Gemini aday tespiti "found us a cave" için kayıt sordu ve onayla kaydetti. (22:05): eve gidip yakındaki kapıları kapattı (#24). (21:55): yeni ev Gemini aday tespitiyle kaydedildi, `sleep` çalıştı (yatakta uyudu, doğma noktası ayarlandı), "go to your house" yeni eve gitti.

## Ayrıntılar ve rapor için çıkarımlar

### A. LLM eylem seçimi ile deterministik kuralların çatışması (#8, #9, #10)
- Canlı çalıştırıcıda eski yerel model (Ollama) döneminden kalan anahtar kelime kuralları, Gemini'ye geçildikten sonra da modelin kararını eziyordu. Oyuncu "Gemini cümlenin bütününü anlamıyor mu?" diye sordu; aslında anlıyordu ama kararı uygulanmıyordu.
- Çözüm: karar sırası tersine çevrildi. Gemini seçiyor; Zod şeması + guard'lar + beceri doğrulaması güvenliği sağlıyor; kurallar yalnızca model hatasında yedek.
- Rapor notu: Güvenlik katmanının (şema/guard/doğrulama) modelin *anlama* yeteneğini kısıtlamadan da korunabildiğini gösteren bir mimari karar.

### B. Eksik beceri karşısında modelin "en yakın aracı" uydurması (#18, #19)
- Uygun beceri yokken Gemini reddetmek yerine benzer bir beceriyi (equip "air", zaten giyili zırhı yeniden giyme) çağırdı ve başarı mesajı üretti.
- Beceri doğrulaması "eşya yuvada mı" kontrolünü geçti; yani doğrulama **çağrılan eylemin** sonucunu doğruluyor, **oyuncunun niyetini** değil.
- Çözüm: eksik beceri eklendi + istemde açık dürüstlük kuralı ("uygun beceri yoksa none de").
- Rapor notu: LLM tabanlı ajanlarda "yetenek halüsinasyonu"; niyet düzeyinde doğrulama ileride değerlendirilebilir.

### C. Hafıza adayı çıkarımının hassasiyeti ve onay yorgunluğu (#1, #10, #12, #13, #21, #23)
- Anahtar kelimeye dayalı aday çıkarımı komut, soru ve şikâyet cümlelerinden aday üretti. Oyuncu tekrarlanan "kaydedeyim mi?" sorularına refleksle "yes" dedi; 12 kalıcı kaydın 11'i anlamsız oldu.
- Bu, F0/F1 politika deneyi için doğrudan veri: gereksiz soru sormanın (önemsiz/soruldu, −0,25) maliyeti oyuncu deneyiminde de görülüyor; ayrıca oyuncu onayı her zaman güvenilir etiket değil.
- Ters yönde de hata oldu (#21): geçerli bir yer tanımı soru sanılıp kaçırıldı ve model kayıt yapılmadığı halde "kaydettim" dedi. Bilgi güncelleme (eski evin yerine yenisi) ve unutma işlemleri başlangıçta tasarımda yoktu.
- Kök çözüm: aday tespiti ve özellik çıkarımı Gemini'ye taşındı; F0/F1 politikası ve doğrudan onay kuralı değişmedi; anahtar kelime çıkarıcısı yedek ve deney koşularında deterministik yol olarak kaldı. Eğitim verisi (`src/learning/datasets.ts`) elle atanmış özelliklerden oluştuğu için politika yeniden eğitilmedi.
- Önceki ara çözüm: açık hatırlama isteği yoksa yalnızca bulunulan yeri tanımlayan cümleler aday; onay/ret sonrası asıl komut kaybolmuyor.

### D. Çok adımlı görevler (#7, #17)
- Hiyerarşik üretim (kütük → tahta → çubuk → tezgah → balta) malzeme yarışına yol açtı: bir ara ürün diğerinin malzemesini tüketti.
- Tek eylem/tur kısıtı, "sandıktaki zırhları giy" gibi doğal istekleri birkaç mesaja böldü. Çözüm: model en fazla 5 adımlık plan dönüyor; her adım yine şema/guard/doğrulamadan geçiyor, başarısızlıkta plan duruyor.

### E. Çevre ve altyapı sorunları (#3, #3b, #4)
- LAN sunucusunun oyun modu dayatması, komut geri bildirimlerinin sohbet olayı olarak gelmesi Mineflayer/LAN davranışlarıdır; deney kurulum yönergesine eklenmeli ("Open to LAN: Survival, Allow Cheats ON").
- Windows ortamında `NODE_ENV=production` ayarlı olduğundan `npm install <paket>` geliştirme bağımlılıklarını (TypeScript, tsx) sildi; paket kurulumunda `npm install --include=dev` kullanılmalı.

## Kapsam değişiklikleri (bu oturumda alınan kararlar)
- Beceri kümesi 5 deney becerisinden 23 eyleme genişletildi: craft, smelt, mine_block, eat, place_block, chest_transfer, attack, sleep, equip, unequip, give_item, use_block, farm, fish, build, pickup_items, set_behavior (+ deney becerileri). Deney becerileri (follow_player, go_to, collect_oak, deposit, stop) ve hafıza/guard mantığı değiştirilmedi.
- Arka plan davranışları: otomatik yeme, kendini/oyuncuyu savunma (varsayılan açık, komutla kapatılabilir).
- Kod, testler ve config tamamen İngilizce; bot yalnızca İngilizce komut anlıyor. `docs/` belgeleri Türkçe tutuldu.
- Model çıktısı hâlâ kod olarak çalıştırılmıyor; yalnızca şemadaki eylem menüsünden seçim yapılıyor (Voyager tarzı kod üretimi bilinçli olarak reddedildi).
- Bu genişleme S1–S4 deney tasarımını ve tekrarlanabilirliği etkileyebilir; danışmanla konuşulmalı.

## Açık konular
- Hiçbir yeni beceri sistematik oyun içi senaryo ile test edilmedi.
- Kendini savunma "hedef alan mob" yerine "6 blok içindeki düşman" yaklaşımı kullanıyor.
- Henüz yok: köylü ticareti, büyü, iksir, redstone, karmaşık yapı tarifleri.
