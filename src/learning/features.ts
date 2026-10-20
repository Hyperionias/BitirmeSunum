// =============================================================================
// features.ts
// -----------------------------------------------------------------------------
// Bu modul, hafiza adaylarinin ozelliklerinden baglam anahtari uretir ve
// metinde dogrudan onay (direct approval) ifadesi arar.
// Girisler: metin (string) ve aday ozellikleri (CandidateFeatures).
// Ciktilar: dogrudan onay var/yok (boolean) ve ayrik baglam anahtari (string).
// Projedeki rolu: sabit politikaya ve tablosal bandite ortak bir ozellik ve
// baglam gosterimi saglamak.
// =============================================================================

import type { CandidateFeatures } from '../domain/types.js';

// Dogrudan onay sayilan Turkce ifadeler; bunlar oyuncunun acik onayidir.
export const DIRECT_APPROVAL_PHRASES: readonly string[] = [
  'bunu hatırla',
  'burayı hatırla',
  'burası önemli',
  'hafızana kaydet',
];

// Kucuk harfe cevirip bosluklari kirptiktan sonra ifade icerigini arar.
/**
 * Metin içinde doğrudan onay (direct approval) ifadesi olup olmadığını kontrol eder.
 */
export function isDirectApproval(
  text: string,
  customPhrases: readonly string[] = DIRECT_APPROVAL_PHRASES,
): boolean {
  const normalized = text.toLowerCase().trim();
  return customPhrases.some((phrase) => normalized.includes(phrase.toLowerCase()));
}

// Ozellikleri ':' ile birlestirerek kararli bir baglam anahtari uretir.
/**
 * Aday özelliklerinden ayrık (discrete) bir bağlam anahtarı çıkarır.
 * Tabular bandit bu anahtarı Q tablosunda indis olarak kullanır.
 */
export function extractContextKey(features: CandidateFeatures): string {
  const type = features.candidate_type;
  const named = features.player_named_location ? 'named' : 'unnamed';
  const taskRel = features.task_relevance ? 'relevant' : 'irrelevant';
  const chest = features.contains_chest ? 'chest' : 'no_chest';
  const resource = features.contains_resource ? 'resource' : 'no_resource';
  const novelty = features.novelty;
  const sim = features.similar_record_exists ? 'has_sim' : 'no_sim';

  return `${type}:${named}:${taskRel}:${chest}:${resource}:${novelty}:${sim}`;
}
