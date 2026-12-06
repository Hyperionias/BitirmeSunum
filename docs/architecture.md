# Modül sorumlulukları

Planlanan akış: Mineflayer → görünür gözlem / yetkili oyuncu konuşması → olay günlüğü → kanıtlı çıkarım → aday → onay iste / atla → gerçek onay → ortak doğrulanmış kayıt → M1 metin indeksi ve M2 grafı → şemalı yanıt → onay/kanıt kontrolü → izinli beceri → oyun durumuyla sonuç doğrulama.

`src/agent` bileşenleri birleştirecek. `src/bot` yalnızca bağlantıyı ve tek yetkili oyuncuyu yönetecek; ham yüklü dünya verisi model veya hafıza katmanına aktarılmayacak. `src/observation` mesafe ve görüş hattını doğrulayacak. Kaynağın görüşten çıkması tükenme sayılmayacak; aynı konum yeniden gözlenecek.

`src/conversation` son altı mesaj ile bekleyen onayları yönetecek. `src/memory` ortak çıkarım, varlık eşleme, tekrar birleştirme ve geçersizleştirme kurallarını uygulayacak. Gerçek oyuncunun açık hatırlama komutu doğrudan onay sayılacak; öğrenme politikasının yalnızca iki eylemi olacak. Reddedilen aday etkin hafızadan çıkarılacak; aday/geri bildirim günlükleri silinmeyecek.

`src/llm` Google Gemini API sohbet (`gemini-3.5-flash-lite`) ve embedding (`gemini-embedding-2`) çağrılarını, süre sınırını ve şema reddini sağlar; projede Ollama veya yerel LLM yoktur. `response-schema.ts` yalnızca çıktı biçimini doğrular. Dayanak kimliklerinin getirilen kayıtlar içinde bulunması ve `direct_approve` kararının gerçek oyuncu ifadesinden kaynaklanması ayrıca denetlenecek. `go_to` ham model koordinatı yerine kayıt kimliği alır; kimlik varlığı, kalıcı konum onayı ve gerçek gitme isteği gelecekte yürütücü tarafından kontrol edilecek.

`src/skills` sadece `follow_player`, `go_to`, `collect_oak`, `deposit`, `stop` işlemlerini çalıştıracak. Her beceri süre sınırı, iptal ve oyun durumuyla sonuç kontrolü gerektirecek. `stop` hareketi ve bekleyen model isteğini iptal edecek. Graf yakınlığı güvenli rota sayılmayacak.

`src/storage` çalışma günlüklerine yalnızca tek JSON nesnesi içeren satır ekleyecek; JSON görünümleri geçici dosya ve atomik yeniden adlandırmayla güncellenecek. Saatler saat dilimli ISO 8601; kimlikler `evt_`, `ent_`, `rel_`, `cand_`, `fb_` önekli olacak. Eşzamanlı yazım ve hata kurtarma tasarımı henüz uygulanmadı.

`src/learning` eğitim, salt okunur çıkarım ve test yollarını ayıracak. `src/experiments` aynı doğrulanmış anlık görüntüyle M0–M2 koşularını yönetecek. M0 kalıcı hafıza okumayacak. Test etiketleri ve cevap anahtarları yalnızca ayrı değerlendiricide bulunacak. Klasör ayrımı tek başına erişim güvenliği sağlamaz; bağımlılık ve veri erişim sınırları uygulama sırasında denetlenecek.

Her gerçek koşuda tohum, başlangıç dünya/anlık görüntü özeti, model tam sürümleri, istem özetleri, yapılandırma, yöntem sırası ve ham ölçümler kaydedilecek. Bilinmeyen ölçüm alanları tahminle doldurulmayacak.
