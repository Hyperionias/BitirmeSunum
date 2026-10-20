// =============================================================================
// fixed-policy.ts
// -----------------------------------------------------------------------------
// Bu modul, F0 sabit kuralli temel politikayi (baseline) uygular.
// Girisler: hafiza adayi (MemoryCandidate).
// Ciktilar: ask_confirmation veya skip_candidate eylemi.
// Projedeki rolu: ogrenilmis politikanin (F1) karsilastirilacagi sabit referans
// noktasi olmak; ogrenme kullanmadan kural tabanli karar verir.
// =============================================================================

import type { MemoryCandidate, PolicyAction } from '../domain/types.js';
import { isDirectApproval } from './features.js';

// F0 temel politikasi; yalnizca kural tabanli karar verir, ogrenme yoktur.
export class FixedPolicy {
  readonly policyVersion = 'F0-fixed-baseline';

  // Adayi sabit kurallara gore degerlendirir ve guvenli varsayilan onayla karar verir.
  /**
   * F0 Sabit Kurallı Politika:
   * 1. Doğrudan onay ("bunu hatırla") ifadesi varsa -> ask_confirmation
   * 2. Oyuncunun adlandırdığı konum (player_named_location) -> ask_confirmation
   * 3. Sandık içeren konum (contains_chest) -> ask_confirmation
   * 4. Görevle ilgili ve yüksek yenilikteki kaynak -> ask_confirmation
   * 5. Diğer tüm sıradan/mükerrer durumlarda -> skip_candidate
   */
  decide(candidate: MemoryCandidate): PolicyAction {
    if (candidate.policy_action === 'direct_approve' || isDirectApproval(candidate.summary)) {
      return 'ask_confirmation';
    }

    const { features } = candidate;

    // Oyuncunun adlandirdigi konum onemli sayilir.
    if (features.player_named_location) {
      return 'ask_confirmation';
    }

    // Sandik iceren konum onemli sayilir.
    if (features.contains_chest) {
      return 'ask_confirmation';
    }

    // Gorevle ilgili, yeni ve daha once gorulmemis kaynak onemli sayilir.
    if (features.task_relevance && features.novelty === 'high' && !features.similar_record_exists) {
      return 'ask_confirmation';
    }

    // Kalan tum siradan veya mukerrer adaylar atlanir.
    return 'skip_candidate';
  }
}
