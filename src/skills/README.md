# İzinli beceriler

`contracts.ts`, `stop.ts`, `follow-player.ts`, `go-to.ts`, `collect-oak.ts`, `deposit.ts` ve `executor.ts` uygulandı. Tüm beceriler iptal (`AbortSignal`), süre sınırı (`timeout_ms`), en fazla iki yeniden planlama (`max_replans`) ve oyun durumuyla sonuç doğrulaması (`verified_success`) içerir. `go_to` için yetkili oyuncu onayı, açık gitme isteği ve onaylı hafızada kanıtlı hedef varlığı zorunludur; `deposit` hem bot envanteri azalışını hem sandık içeriği artışını doğrular. Gerçek Mineflayer dünya adaptörü gözlem katmanıyla birlikte bağlanacaktır.
