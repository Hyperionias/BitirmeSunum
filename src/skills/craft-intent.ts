/**
 * Resolves a craft request from a player message.
 *
 * Input: message text, item-name validity checker, inventory counter.
 * Output: { item, count } or null. No model is used; deterministic.
 */
export interface CraftRequest {
  readonly item: string;
  readonly count: number;
}

const CRAFT_VERB = /\b(craft|make|build|create)\b/i;

// Tier words and tool kinds.
const TOOL_KINDS: Record<string, string> = {
  axe: 'axe', pickaxe: 'pickaxe', sword: 'sword',
  shovel: 'shovel', hoe: 'hoe',
};
const TIERS: Record<string, string> = {
  wooden: 'wooden', wood: 'wooden',
  stone: 'stone', iron: 'iron', golden: 'golden',
  diamond: 'diamond',
};
// Tier -> item prefix and main material (the best tier available in inventory is chosen).
const TIER_ORDER: ReadonlyArray<readonly [string, string]> = [
  ['diamond', 'diamond'], ['iron', 'iron_ingot'], ['stone', 'cobblestone'], ['wooden', 'oak_planks'],
];
const ALIASES: Record<string, string> = {
  'crafting table': 'crafting_table', 'work bench': 'crafting_table', planks: 'oak_planks', plank: 'oak_planks',
  sticks: 'stick', torches: 'torch', chests: 'chest', bed: 'white_bed', door: 'oak_door',
};

export function resolveCraftRequest(
  message: string,
  isKnownItem: (name: string) => boolean,
  inventoryCount: (name: string) => number,
): CraftRequest | null {
  const text = message.toLowerCase();
  if (!CRAFT_VERB.test(text)) return null;
  const words = text.match(/[a-z0-9]+/g) ?? [];

  const numWord = words.find((w) => /^\d{1,2}$/.test(w));
  const count = numWord ? Math.min(Math.max(parseInt(numWord, 10), 1), 64) : 1;

  // Tools: tier + kind.
  const kindWord = words.find((w) => TOOL_KINDS[w] !== undefined);
  if (kindWord) {
    const kind = TOOL_KINDS[kindWord]!;
    const tierWord = words.find((w) => TIERS[w] !== undefined);
    if (tierWord) {
      const name = `${TIERS[tierWord]}_${kind}`;
      return isKnownItem(name) ? { item: name, count } : null;
    }
    for (const [tier, material] of TIER_ORDER) {
      if (tier !== 'wooden' && inventoryCount(material) < 3) continue;
      const name = `${tier}_${kind}`;
      if (isKnownItem(name)) return { item: name, count };
    }
    return null;
  }

  // Two-word aliases, then single words, then direct item names.
  for (const [alias, item] of Object.entries(ALIASES)) {
    if (alias.includes(' ') && text.includes(alias)) return { item, count };
  }
  for (const word of words) {
    const aliased = ALIASES[word];
    if (aliased && isKnownItem(aliased)) return { item: aliased, count };
  }
  for (const len of [3, 2, 1]) {
    for (let i = 0; i + len <= words.length; i++) {
      const candidate = words.slice(i, i + len).join('_');
      if (candidate.length <= 2) continue;
      if (isKnownItem(candidate)) return { item: candidate, count };
      if (isKnownItem(`${candidate}s`)) return { item: `${candidate}s`, count };
    }
  }
  return null;
}
