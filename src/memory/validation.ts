/**
 * Hafiza adayi dogrulama (validation) mantigi.
 *
 * Bu modul, bir hafiza adayinin kalici hafizaya yazilmadan once gecerli
 * olup olmadigini kontrol eden CandidateValidator sinifini icerir. M0 kipi,
 * kimlik bicimi, dayanak olaylar ve oyuncu onayi burada denetlenir.
 *
 * Girdi: AppConfig, MemoryMode ve MemoryCandidate degerleri.
 * Cikti: CandidateValidationResult (gecerli / gecersiz + neden).
 * Projedeki rolu: onaysiz ya da eksik dayanakli adaylarin hafizaya sizmasini onler.
 */
import type { AppConfig, MemoryMode } from '../config/schema.js';
import type { MemoryCandidate } from '../domain/types.js';

/**
 * Bir aday dogrulamasinin sonucunu tasir: gecerli mi ve degilse neden.
 */
export interface CandidateValidationResult {
  readonly valid: boolean;
  readonly reason?: string | undefined;
}

/**
 * Hafiza adaylarini yapilandirmaya gore dogrulayan sinif.
 */
export class CandidateValidator {
  constructor(private readonly config: AppConfig) {}

  // Tek bir adayi dogrular; ilk gecersiz kosulda nedeniyle birlikte reddeder.
  validateCandidate(candidate: MemoryCandidate, memoryMode: MemoryMode): CandidateValidationResult {
    // M0 kipinde kalici hafiza yazimi tamamen kapalidir.
    if (memoryMode === 'M0') {
      return { valid: false, reason: 'M0 kipinde kalıcı hafıza yazımı devre dışıdır.' };
    }

    // Aday kimligi cand_ onekiyle baslamali ve bos olmamali.
    if (!candidate.candidate_id || !candidate.candidate_id.startsWith('cand_')) {
      return { valid: false, reason: 'Geçersiz veya eksik candidate_id (cand_ öneki zorunlu).' };
    }

    // Adayin en az bir dayanak olay kimligi (evidence_id) olmali.
    if (!Array.isArray(candidate.created_from_event_ids) || candidate.created_from_event_ids.length === 0) {
      return { valid: false, reason: 'Adayın en az bir dayanak olay kimliği (evidence_id) bulunmalıdır.' };
    }

    for (const evtId of candidate.created_from_event_ids) {
      // Her dayanak kimligi evt_ onekiyle baslamali.
      if (!evtId.startsWith('evt_')) {
        return { valid: false, reason: `Geçersiz dayanak kimliği biçimi: ${evtId}` };
      }
    }

    // Onaysiz bir aday kalici konum tasiyamaz.
    if (candidate.proposed_entity?.position && candidate.status !== 'approved') {
      return { valid: false, reason: 'Oyuncu onayı olmadan kalıcı konum yazılamaz.' };
    }

    // Tum kurallar gecti; aday gecerli kabul edilir.
    return { valid: true };
  }

  // Verilen aday listesinden yalnizca gecerli olanlari dondurur.
  validateCandidates(
    candidates: readonly MemoryCandidate[],
    memoryMode: MemoryMode,
  ): readonly MemoryCandidate[] {
    return candidates.filter(c => this.validateCandidate(c, memoryMode).valid);
  }
}
