# Deneyler ve ölçüm

Uygulanan dosyalar: `manifest.ts`, `metrics.ts`, `memory-runner.ts`, `feedback-runner.ts`, `evaluator.ts` ve `index.ts`. 36 ana hafıza koşusu (S1–S4 × M0–M2 × 3 tekrar) ve ayrı F0/F1 politika testi hazırlandı. Ajanın cevap anahtarlarına (`getScenarioAnswerKeys`) ve gizli dünya durumuna erişimi yalıtıldı. Her koşu tohum (22011645), sürüm, yapılandırma ve ham ölçümleri JSONL olarak kaydeder. Gerçek oyun/model koşuları henüz çalıştırılmadı; mevcut testler deterministik doğrulama sağlar.
