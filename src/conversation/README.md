# Konuşma, Hafıza Adayı ve Onay Modülü

Bu modül oyuncu-bot konuşma penceresini, hafıza adaylarının çıkarımını ve yetkili oyuncu onay/ret akışını yönetir.

## Dosyalar

- `recent-messages.ts`: Son altı mesajı (veya yapılandırılan sayıda mesajı) tutan kayan pencere; konuşma olayları üretir ve M0/M1/M2 istemlerine uygun biçimlendirir.
- `candidate-extractor.ts`: Konuşmadan hafıza adaylarını ve özellik vektörünü (`explicit_memory_request`, `player_named_location`, `contains_resource`, `contains_chest` vb.) çıkarır. Açık "bunu hatırla" ifadeleri doğrudan onay gerektirir.
- `confirmation.ts`: `ConfirmationManager` sınıfı üzerinden onay bekleyen adayları yönetir. Yalnızca yetkili oyuncunun cevabını işler; onaylanan adayı kalıcı kayda hazırlar, reddedilen veya onaysız adayların `go_to` veya kalıcı konuma erişmesini engeller.
- `index.ts`: Modül dışa aktarımları.
