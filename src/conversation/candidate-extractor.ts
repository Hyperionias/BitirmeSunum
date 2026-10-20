/**
 * Konusma mesajlarindan hafiza adayi cikaran modul.
 *
 * Oyuncunun mesajini inceler; dogrudan onay, kaynak, sandik veya
 * adlandirilmis yer isaretlerini yakalar ve bir MemoryCandidate uretir.
 * Aday cikaramadigi durumda null doner. Uretilen aday, onay akisina
 * (confirmation) iletilir.
 *
 * Giris: oyuncu mesaji (string) ve ExtractionContext baglami.
 * Cikis: MemoryCandidate (aday) veya null.
 * Rol: M0-M1-M2 hafiza adaylarinin ilk olusturuldugu nokta.
 */
import { randomUUID } from 'node:crypto';
import type { CandidateFeatures, CandidateId, EventId, MemoryCandidate, Position } from '../domain/types.js';

// Dogrudan onay sayilan oyuncu ifadeleri; bunlar adayi sorulmadan onaylar.
export const DIRECT_APPROVAL_PHRASES = [
  'bunu hatırla',
  'burayı hatırla',
  'burası önemli',
  'hafızana kaydet',
] as const;

// Aday cikarma icin gerekebilecek cevre bilgileri; hepsi istege baglidir.
export interface ExtractionContext {
  readonly eventId?: EventId | undefined;
  readonly position?: Position | null | undefined;
  readonly worldId?: string | undefined;
  readonly dimension?: string | undefined;
  readonly existingEntityNames?: readonly string[] | undefined;
}

// Mesaji cozumleyip bir hafiza adayi uretir; aday uretilemezse null doner.
export function extractMemoryCandidate(
  message: string,
  context: ExtractionContext = {},
): MemoryCandidate | null {
  // Mesaji kucuk harfe indirip karsilastirmaya hazirlar.
  const normalized = message.trim().toLowerCase();
  if (!normalized) return null;

  // Mesaj dogrudan onay ifadelerinden birini iceriyor mu?
  const isDirectApproval = DIRECT_APPROVAL_PHRASES.some(phrase => normalized.includes(phrase));

  // Kaynak veya maden turu kelime gruplarini arar.
  const containsResource = /(elmas|demir|kömür|altın|cevher|ore|meşe|oak|odun|tahta|ağaç|maden)/i.test(normalized);
  // Sandik veya depo iliskili ifadeleri arar.
  const containsChest = /(sandık|kutu|depo|chest|bırakma noktası)/i.test(normalized);
  // Oyuncunun adlandirdigi yer isaretlerini arar.
  const playerNamedLocation = /(burası|ev|evimiz|kamp|üs|base|tarla|çiftlik|liman|mağara|nehir|göl)/i.test(normalized);
  // Acik hafiza istegi: dogrudan onay veya hatirlatma fiilleri.
  const explicitMemoryRequest = isDirectApproval || /(hatırla|unutma|kaydet|aklında tut|belleğe al)/i.test(normalized);

  // Hicbir sinyal yoksa aday uretme.
  if (!explicitMemoryRequest && !containsResource && !containsChest && !playerNamedLocation) {
    return null;
  }

  // Aday turunu sinyallere gore belirler; sandik > kaynak > yer > oyuncu gercegi.
  let candidateType: 'resource_location' | 'named_place' | 'chest_location' | 'player_fact' = 'named_place';
  if (containsChest) {
    candidateType = 'chest_location';
  } else if (containsResource) {
    candidateType = 'resource_location';
  } else if (playerNamedLocation) {
    candidateType = 'named_place';
  } else {
    candidateType = 'player_fact';
  }

  // Var olan varlik isimleriyle benzerlik; tekrar varsa yenilik dusuk sayilir.
  const existingNames = context.existingEntityNames ?? [];
  const similarRecordExists = existingNames.some(name => normalized.includes(name.toLowerCase()));
  const novelty: 'high' | 'medium' | 'low' = similarRecordExists ? 'low' : 'high';
  const taskRelevance = containsResource || containsChest || playerNamedLocation;

  // Politika modeline girecek ozellik vektoru.
  const features: CandidateFeatures = {
    candidate_type: candidateType,
    explicit_memory_request: explicitMemoryRequest,
    player_named_location: playerNamedLocation,
    task_relevance: taskRelevance,
    contains_resource: containsResource,
    contains_chest: containsChest,
    novelty,
    similar_record_exists: similarRecordExists,
  };

  // Kararli on eklerle kimlik uretir (cand_, evt_).
  const candidateId: CandidateId = `cand_${randomUUID()}`;
  const eventIds: readonly EventId[] = context.eventId ? [context.eventId] : [`evt_${randomUUID()}`];

  // Dogrudan onay varsa dogrudan onayla, yoksa onay iste.
  const policyAction = isDirectApproval ? 'direct_approve' : 'ask_confirmation';
  const status = isDirectApproval ? 'approved' : 'pending';

  // Aday nesnesini birlestirir; konum ve varlik onerisi varsa ekler.
  return {
    schema_version: '1.0',
    candidate_id: candidateId,
    created_from_event_ids: eventIds,
    candidate_type: candidateType,
    summary: message.trim(),
    features,
    policy_action: policyAction,
    status,
    ...(context.position ? { position: context.position } : {}),
    ...(context.position && context.worldId && context.dimension
      ? {
          proposed_entity: {
            type: candidateType === 'chest_location' ? 'chest' : candidateType === 'resource_location' ? 'resource' : 'place',
            name: message.trim().slice(0, 40),
            world_id: context.worldId,
            dimension: context.dimension,
            position: context.position,
          },
        }
      : {}),
  };
}
