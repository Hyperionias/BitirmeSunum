/**
 * Module extracting memory candidates from conversation messages.
 *
 * Inspects the player's message; detects direct approval, resource, chest or
 * named-place signals and produces a MemoryCandidate. Returns null when no
 * candidate can be extracted. The produced candidate is passed to the
 * confirmation flow.
 *
 * Input: player message (string) and ExtractionContext.
 * Output: MemoryCandidate or null.
 * Role: the point where M0-M1-M2 memory candidates are first created.
 */
import { randomUUID } from 'node:crypto';
import { DIRECT_APPROVAL_PHRASES } from '../domain/types.js';
import { cleanPlaceName } from '../memory/place-kind.js';
import type { CandidateFeatures, CandidateId, EventId, MemoryCandidate, Position } from '../domain/types.js';

// Direct approval phrases come from the shared source in domain/types.ts.
export { DIRECT_APPROVAL_PHRASES };

// Parses explicit X Y Z coordinates in a message (e.g. "-481 112 211" or "x:-481 y:112 z:211").
export function parseExplicitCoordinates(message: string): Position | null {
  const labeledMatch = message.match(
    /x\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]+\s*y\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]+\s*z\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i,
  );
  if (labeledMatch) {
    return {
      x: Math.round(Number(labeledMatch[1])),
      y: Math.round(Number(labeledMatch[2])),
      z: Math.round(Number(labeledMatch[3])),
    };
  }

  const tripleMatch = message.match(
    /(?:^|[\s(])(-?\d{1,6})\s*[,\s]\s*(-?\d{1,4})\s*[,\s]\s*(-?\d{1,6})(?=$|[\s).,!?])/,
  );
  if (tripleMatch) {
    const x = Number(tripleMatch[1]);
    const y = Number(tripleMatch[2]);
    const z = Number(tripleMatch[3]);
    if (y >= -64 && y <= 320) {
      return { x: Math.round(x), y: Math.round(y), z: Math.round(z) };
    }
  }
  return null;
}

// Optional surrounding info that may be needed for candidate extraction.
export interface ExtractionContext {
  readonly eventId?: EventId | undefined;
  readonly position?: Position | null | undefined;
  readonly worldId?: string | undefined;
  readonly dimension?: string | undefined;
  readonly existingEntityNames?: readonly string[] | undefined;
}

// Parses the message and produces a memory candidate; returns null if none.
export function extractMemoryCandidate(
  message: string,
  context: ExtractionContext = {},
): MemoryCandidate | null {
  // Lowercases the message for comparison.
  const normalized = message.trim().toLowerCase();
  if (!normalized) return null;

  // Does the message contain a direct approval phrase?
  const explicitCoords = parseExplicitCoordinates(message);
  const isDirectApproval = DIRECT_APPROVAL_PHRASES.some((phrase) => normalized.includes(phrase));

  // Looks for resource or ore keywords.
  const containsResource =
    /(diamond|iron|coal|gold|ore|oak|birch|spruce|wood|log|tree|mine)/i.test(
      normalized,
    );
  // Looks for chest or storage related phrases.
  const containsChest =
    /(chest|storage|box|stash|container)/i.test(normalized);
  // Looks for player-named place markers.
  const playerNamedLocation =
    /(here is|this is|home|house|base|camp|farm|port|cave|river|lake|village|spawn)/i.test(
      normalized,
    );
  // Explicit memory request: direct approval or remember-style verbs.
  const explicitMemoryRequest =
    isDirectApproval ||
    /(remember|save|memorize|record|keep in mind)/i.test(
      normalized,
    );

  // Without an explicit memory request, do not create candidates from questions or direct action commands.
  if (!explicitMemoryRequest) {
    const isQuestion =
      /[?]\s*$|^(where|what|how|which|who|is|are|do|does|did|can|could|have|has)\b/i.test(
        normalized,
      );
    const hasDeicticPlace =
      /\b(here is|this is|this place|this location)\b/i.test(
        normalized,
      );
    const isActionCommand =
      /\b(collect|chop|mine|gather|dig|digging|go|goto|walk|move|follow|come|deposit|put|store|take|place|break|cut|get|harvest|clear|climb|jump|make|craft|build|create|smelt|cook|bake|roast|melt|fry|eat|sleep|fight|attack|kill|equip|drop|lead|guide|bring|show|return|head|navigate|travel)\b/i.test(
        normalized,
      );
    if (isQuestion || (isActionCommand && !hasDeicticPlace)) {
      return null;
    }
    // Without an explicit request, only a statement about the current place ("this is our base") is a candidate.
    if (!hasDeicticPlace && !/\b(here|this|there)\b/i.test(normalized)) {
      return null;
    }
  }

  // No signals: produce no candidate.
  if (!explicitMemoryRequest && !containsResource && !containsChest && !playerNamedLocation) {
    return null;
  }

  // Determines candidate type from signals; chest > resource > place > player fact.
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

  // Similarity with existing entity names; repeats count as low novelty.
  const existingNames = context.existingEntityNames ?? [];
  const similarRecordExists = existingNames.some(name => normalized.includes(name.toLowerCase()));
  const novelty: 'high' | 'medium' | 'low' = similarRecordExists ? 'low' : 'high';
  const taskRelevance = containsResource || containsChest || playerNamedLocation;

  // Feature vector for the policy model.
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

  // Generates IDs with stable prefixes (cand_, evt_).
  const candidateId: CandidateId = `cand_${randomUUID()}`;
  const eventIds: readonly EventId[] = context.eventId ? [context.eventId] : [`evt_${randomUUID()}`];

  // Approve directly on direct approval, otherwise ask for confirmation.
  const policyAction = isDirectApproval ? 'direct_approve' : 'ask_confirmation';
  const status = isDirectApproval ? 'approved' : 'pending';

  // Builds the candidate; uses explicit coordinates if present, else the context position.
  const resolvedPosition = explicitCoords ?? context.position ?? undefined;
  return {
    schema_version: '1.0',
    candidate_id: candidateId,
    created_from_event_ids: eventIds,
    candidate_type: candidateType,
    summary: message.trim(),
    features,
    policy_action: policyAction,
    status,
    ...(resolvedPosition ? { position: resolvedPosition } : {}),
    ...(resolvedPosition && context.worldId && context.dimension
      ? {
          proposed_entity: {
            type:
              candidateType === 'chest_location'
                ? 'chest'
                : candidateType === 'resource_location'
                  ? 'resource'
                  : 'place',
            name: cleanPlaceName(message),
            world_id: context.worldId,
            dimension: context.dimension,
            position: resolvedPosition,
          },
        }
      : {}),
  };
}
