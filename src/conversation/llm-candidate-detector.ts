/**
 * LLM-based memory candidate detection.
 *
 * The language model reads the whole sentence and decides whether it describes something
 * worth remembering (a place, chest, resource or player fact) and fills the SAME feature
 * fields the keyword extractor produces. The ask/skip decision is still made by the
 * F0/F1 policy, and direct approval still requires an explicit "remember this"-style phrase.
 *
 * Returns: a MemoryCandidate, null (nothing to remember), or undefined (model failure ->
 * the caller falls back to the keyword extractor).
 */
import { randomUUID } from 'node:crypto';
import { DIRECT_APPROVAL_PHRASES } from '../domain/types.js';
import type { CandidateFeatures, CandidateId, EventId, MemoryCandidate } from '../domain/types.js';
import { parseExplicitCoordinates, type ExtractionContext } from './candidate-extractor.js';

// Calls the model with a system + user prompt and returns parsed JSON (throws on failure).
export type LlmJsonCaller = (systemPrompt: string, userPrompt: string) => Promise<unknown>;

export const CANDIDATE_DETECTOR_SYSTEM_PROMPT = `You classify ONE chat message from a Minecraft player to a companion bot.
Decide whether the message STATES information worth saving in long-term memory:
a named place (home, base, farm, mine, bed...), a chest/storage location, a resource location, or a durable player fact/preference.
NOT candidates: requests for the bot to do something, even with typos ("found us a cave" usually means "find us a cave"), commands ("go to your house", "make an axe"), questions ("where is your house?", "is this your house"),
complaints, greetings, small talk, confirmations ("yes", "no"), and anything about the bot's current task only.
A statement may contain words like "where" and still be a statement ("this place where I am standing is your house").

Return ONLY JSON:
{
  "is_candidate": boolean,
  "candidate_type": "named_place" | "resource_location" | "chest_location" | "player_fact",
  "name": "short name of the thing to remember, max 40 chars, e.g. \\"your house\\", \\"iron mine\\", \\"north storage chest\\"",
  "explicit_memory_request": boolean,   // the player explicitly asks to remember/save/mark it
  "player_named_location": boolean,     // the player names or labels a place
  "task_relevance": boolean,            // useful for future tasks (navigation, storage, resources)
  "contains_resource": boolean,         // mentions a resource (ore, wood, crops...)
  "contains_chest": boolean             // mentions a chest/storage
}
If is_candidate is false, the other fields may be false/empty.`;

const CANDIDATE_TYPES = ['named_place', 'resource_location', 'chest_location', 'player_fact'] as const;

export async function detectMemoryCandidateWithLlm(
  message: string,
  context: ExtractionContext,
  callLlm: LlmJsonCaller,
): Promise<MemoryCandidate | null | undefined> {
  const text = message.trim();
  if (!text) return null;
  let raw: any;
  try {
    raw = await callLlm(CANDIDATE_DETECTOR_SYSTEM_PROMPT, `Player message: ${JSON.stringify(text)}`);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || typeof raw.is_candidate !== 'boolean') return undefined;
  if (!raw.is_candidate) return null;
  if (!CANDIDATE_TYPES.includes(raw.candidate_type)) return undefined;

  const bool = (v: unknown) => v === true;
  const normalized = text.toLowerCase();
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : text.slice(0, 40);
  const existingNames = context.existingEntityNames ?? [];
  const similarRecordExists = existingNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const candidateType = raw.candidate_type as (typeof CANDIDATE_TYPES)[number];

  const features: CandidateFeatures = {
    candidate_type: candidateType,
    explicit_memory_request: bool(raw.explicit_memory_request),
    player_named_location: bool(raw.player_named_location),
    task_relevance: bool(raw.task_relevance),
    contains_resource: bool(raw.contains_resource),
    contains_chest: bool(raw.contains_chest),
    novelty: similarRecordExists ? 'low' : 'high',
    similar_record_exists: similarRecordExists,
  };

  // Direct approval stays tied to an explicit approval phrase from the real player.
  const isDirectApproval = DIRECT_APPROVAL_PHRASES.some((phrase) => normalized.includes(phrase));
  const resolvedPosition = parseExplicitCoordinates(text) ?? context.position ?? undefined;
  const candidateId: CandidateId = `cand_${randomUUID()}`;
  const eventIds: readonly EventId[] = context.eventId ? [context.eventId] : [`evt_${randomUUID()}`];

  return {
    schema_version: '1.0',
    candidate_id: candidateId,
    created_from_event_ids: eventIds,
    candidate_type: candidateType,
    summary: text,
    features,
    policy_action: isDirectApproval ? 'direct_approve' : 'ask_confirmation',
    status: isDirectApproval ? 'approved' : 'pending',
    ...(resolvedPosition ? { position: resolvedPosition } : {}),
    ...(resolvedPosition && context.worldId && context.dimension
      ? {
          proposed_entity: {
            type:
              candidateType === 'chest_location' ? 'chest' : candidateType === 'resource_location' ? 'resource' : 'place',
            name,
            world_id: context.worldId,
            dimension: context.dimension,
            position: resolvedPosition,
          },
        }
      : {}),
  };
}
