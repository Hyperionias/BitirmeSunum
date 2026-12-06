/**
 * M1 memory retrieval via vector similarity.
 *
 * This module computes cosine similarity between the embedding vectors of verified
 * entities and the query vector; it ranks entities by similarity
 * and packs them within the 700-token budget.
 *
 * Input: query vector, entities and entity embedding map.
 * Output: M1RetrievalResult (ranked entities, evidence, tokens and text).
 * Role in the project: the method that retrieves verified records by vector similarity.
 */
import type { Entity, EventId } from '../../domain/types.js';
import { DEFAULT_MEMORY_BUDGET_TOKENS, packWithinBudget } from './budget.js';

/**
 * Computes cosine similarity between two vectors; returns 0 on mismatch.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  // Similarity is 0 if dimensions mismatch or vectors are empty.
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const valA = a[i]!;
    const valB = b[i]!;
    dot += valA * valB;
    normA += valA * valA;
    normB += valB * valB;
  }
  // Denominator is the square root of the product of norms; returns 0 if zero.
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dot / denominator;
}

/**
 * Carries an entity together with its similarity score.
 */
export interface ScoredEntity {
  readonly entity: Entity;
  readonly similarity: number;
}

/**
 * M1 retrieval result: ranked entities, evidence IDs, tokens and text.
 */
export interface M1RetrievalResult {
  readonly retrievedEntities: readonly Entity[];
  readonly scoredEntities: readonly ScoredEntity[];
  readonly evidenceIds: readonly EventId[];
  readonly totalTokens: number;
  readonly formattedPrompt: string;
}

/**
 * Converts an entity to a single line of text for the model, including its entity_id,
 * temporal status, and timestamp so the model can cite target_entity_id and handle S3 updates.
 */
export function formatEntitySummary(entity: Entity): string {
  const posStr = entity.position ? `(${entity.position.x}, ${entity.position.y}, ${entity.position.z})` : 'unknown';
  const statusStr = entity.status ?? 'active';
  const timeStr = entity.updated_at ?? entity.observed_at;
  return `[ID: ${entity.entity_id}] [${entity.type.toUpperCase()}] ${entity.name} - Position: ${posStr} - Status: ${statusStr} - Observed: ${timeStr} [Evidence: ${entity.evidence_ids.join(', ')}]`;
}

/**
 * M1 vector search: computes query similarity against verified entity embeddings,
 * ranks by highest similarity and packs within the 700-token budget.
 */
export function retrieveM1Entities(
  queryEmbedding: Float32Array,
  entities: readonly Entity[],
  entityEmbeddings: ReadonlyMap<string, Float32Array>,
  budgetTokens: number = DEFAULT_MEMORY_BUDGET_TOKENS,
  minSimilarity: number = -Infinity,
): M1RetrievalResult {
  const scored: ScoredEntity[] = [];

  // Computes cosine similarity for each entity with an embedding, otherwise score 0.
  for (const entity of entities) {
    const emb = entityEmbeddings.get(entity.entity_id);
    const sim = emb ? cosineSimilarity(queryEmbedding, emb) : 0;
    scored.push({ entity, similarity: sim });
  }

  // Sort by descending similarity
  scored.sort((a, b) => b.similarity - a.similarity);

  const eligible = minSimilarity > -Infinity
    ? scored.filter((item) => item.similarity >= minSimilarity)
    : scored;

  // Packs ranked candidates to fit the token budget.
  const packResult = packWithinBudget(
    eligible,
    item => formatEntitySummary(item.entity),
    budgetTokens,
  );

  // Collects unique evidence event IDs of the packed entities.
  const retrieved = packResult.items.map(i => i.entity);
  const evidenceIds: EventId[] = [];
  for (const ent of retrieved) {
    for (const eid of ent.evidence_ids) {
      if (!evidenceIds.includes(eid)) {
        evidenceIds.push(eid);
      }
    }
  }

  // Builds a readable text prompt for the retrieved entities.
  const formattedPrompt = retrieved.length > 0
    ? retrieved.map(formatEntitySummary).join('\n')
    : 'No relevant memory records found.';

  return {
    retrievedEntities: retrieved,
    scoredEntities: scored,
    evidenceIds,
    totalTokens: packResult.totalTokens,
    formattedPrompt,
  };
}
