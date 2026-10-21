/**
 * Model yaniti dogrulayici.
 *
 * Bu modul, dil modelinden gelen yaniti adim adim denetler: once dayanaklar,
 * sonra eylem ve argumanlar, en sonda Zod semasi.
 * Girdi: ham model yaniti, uygulama ayarlari ve gecerli dayanak kimlikleri kumesi.
 * Cikti: ResponseValidationResult (gecerli mi, hatalar ve varsa dogrulanmis veri).
 * Projedeki rolu: model ciktisinin deney kurallarina uygunlugunu son kapida kontrol eder.
 */
import { agentResponseSchema, type AgentResponse } from './response-schema.js';
import type { AppConfig } from '../config/schema.js';

// Dogrulama sonucunu tasiyan arayuz; hata varsa valid=false ve errors doludur.
export interface ResponseValidationResult {
  readonly valid: boolean;
  readonly errors?: string[] | undefined;
  readonly data?: AgentResponse | undefined;
}

// Ham yaniti kural sirasiyla dogrular; sorun bulunursa hatalari dondurur.
export function validateAgentResponse(
  response: unknown,
  config: AppConfig,
  validEvidenceIds?: ReadonlySet<string>,
): ResponseValidationResult {
  // Toplanan hatalar bu dizide biriktirilir.
  const errors: string[] = [];
  // Bilinmeyen alanlara guvenle erisebilmek icin any kullanilir.
  const r = response as any;

  // 1. Dayanak kontrolu
  const evidenceIds = r?.evidence_ids;
  // Gorus hatti kurali aciksa en az bir dayanak zorunlu tutulur.
  const requiredEvidenceCount = config.observation.require_line_of_sight ? 1 : 0;

  // Dayanak dizisi yok ya da gereken sayidan az; hata kaydedilir.
  if (!Array.isArray(evidenceIds) || evidenceIds.length < requiredEvidenceCount) {
    errors.push('Eksik dayanaklar');
  }

  // Gecerli kume verildiyse, bilinmeyen dayanak kimlikleri ayiklanir.
  if (validEvidenceIds && Array.isArray(evidenceIds) && evidenceIds.length > 0) {
    const invalidIds = evidenceIds.filter(id => !validEvidenceIds.has(id));
    if (invalidIds.length > 0) {
      errors.push(`Dayanak hatası: Bilinmeyen veya getirilmemiş dayanak kimlikleri: ${invalidIds.join(', ')}`);
    }
  }

  // 2. Eylem ve arguman kontrolleri
  // Eylem adi ve arguman nesnesi ayri okunur.
  const action = r?.action;
  const args = r?.action_args;

  // Eylem, izinli listedeki bir degerse gecerlidir.
  if (typeof action !== 'string' || !['none', 'follow_player', 'go_to', 'collect_oak', 'deposit', 'stop'].includes(action)) {
    errors.push('Geçersiz eylem (action) değeri');
  }

  // Her beceri kendi zorunlu argumanini dogrular.
  switch (action) {
    case 'go_to':
      // go_to icin hedef varlik kimligi gerekir.
      if (!args?.target_entity_id || typeof args.target_entity_id !== 'string') {
        errors.push('Eylem argümanı "target_entity_id" eksik veya geçersiz');
      }
      break;
    case 'collect_oak':
      // collect_oak icin pozitif bir sayi gerekir.
      if (typeof args?.count !== 'number' || args.count <= 0) {
        errors.push('Eylem argümanı "count" eksik veya geçersiz');
      }
      break;
    case 'deposit':
      // deposit icin sandik varlik kimligi gerekir.
      if (!args?.chest_entity_id || typeof args.chest_entity_id !== 'string') {
        errors.push('Eylem argümanı "chest_entity_id" eksik veya geçersiz');
      }
      break;
  }

  // 3. Sema dogrulamasi
  // Son olarak Zod semasi tum alanlari birlikte denetler.
  const result = agentResponseSchema.safeParse(response);
  if (!result.success) {
    // Semadaki her sorun, yolu ve mesajiyla hata listesine eklenir.
    for (const issue of result.error.issues) {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
  }

  // Hata varsa gecersiz; yoksa dogrulanmis veriyle gecerli sonuc doner.
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, data: result.data };
}
