# Yerel depolama

`append-jsonl.ts`, `atomic-json.ts` ve `read-only-policy.ts` uygulandı. JSONL dosyalarında satır başına tek geçerli JSON nesnesi eklemeli olarak yazılır; mevcut satırlar korunur. JSON görünümleri geçici dosya ve atomik yeniden adlandırmayla yazılır. Eğitim ('training') dışındaki çıkarım ve test yolları `policy.json` dosyasını değiştiremez; dondurulmuş politika güncellenemez.
