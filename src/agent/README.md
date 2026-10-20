# Orkestrasyon

Uygulanan dosyalar: `guards.ts`, `orchestrator.ts` ve `index.ts`. Görünür kanıt, gerçek oyuncu onayı, getirilmiş `evidence_ids`, gerçek gitme isteği, izinli beceri ve iptal kontrolleri tüm alt modülleri (`bot`, `observation`, `conversation`, `memory`, `learning`, `llm`, `skills`) birleştirir. Model şemasından geçmek tek başına eylem izni sayılmaz; yürütme öncesi `evaluateAgentGuards` ile denetlenir.
