/**
 * Token budget helpers for memory retrieval.
 *
 * This module roughly estimates the token count of text and packs the given
 * items in priority order so as not to exceed the default 700-token
 * budget.
 *
 * Input: text or items convertible to text, and a max token budget.
 * Output: estimated token count and a BudgetPackResult.
 * Role in the project: enforces the shared token limit of M1 and M2 retrieval output.
 */
// Shared memory budget: 700 tokens (fixed for M1 and M2 in the experiment).
export const DEFAULT_MEMORY_BUDGET_TOKENS = 700;

/**
 * Character-based token estimate for mixed natural-language and code text (~3 chars / token).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

/**
 * Result of items packed within the budget; reports whether the limit was exceeded.
 */
export interface BudgetPackResult<T> {
  readonly items: readonly T[];
  readonly totalTokens: number;
  readonly exceeded: boolean;
}

/**
 * Packs the given items in priority order without exceeding the budget (default 700 tokens).
 */
export function packWithinBudget<T>(
  items: readonly T[],
  itemToText: (item: T) => string,
  maxBudgetTokens: number = DEFAULT_MEMORY_BUDGET_TOKENS,
): BudgetPackResult<T> {
  const packed: T[] = [];
  let currentTokens = 0;
  let exceeded = false;

  // Adds items to the pack in order until the budget is exceeded.
  for (const item of items) {
    const text = itemToText(item);
    const tokens = estimateTokens(text);

    // Stops packing and flags overflow if the next item would exceed the budget.
    if (currentTokens + tokens > maxBudgetTokens) {
      exceeded = true;
      break;
    }

    packed.push(item);
    currentTokens += tokens;
  }

  return {
    items: packed,
    totalTokens: currentTokens,
    exceeded,
  };
}
