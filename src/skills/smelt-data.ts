/**
 * Smelting recipes and fuel data.
 *
 * minecraft-data does not include furnace recipes, so common 1.20.1 ones are listed by hand.
 * Input: output item name. Output: accepted input items.
 */
export const SMELT_RECIPES: Readonly<Record<string, readonly string[]>> = {
  iron_ingot: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'],
  gold_ingot: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'],
  copper_ingot: ['raw_copper', 'copper_ore', 'deepslate_copper_ore'],
  netherite_scrap: ['ancient_debris'],
  glass: ['sand', 'red_sand'],
  stone: ['cobblestone'],
  smooth_stone: ['stone'],
  deepslate: ['cobbled_deepslate'],
  bricks: ['clay_ball'],
  nether_brick: ['netherrack'],
  terracotta: ['clay'],
  charcoal: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log'],
  smooth_sandstone: ['sandstone'],
  smooth_red_sandstone: ['red_sandstone'],
  smooth_quartz: ['quartz_block'],
  cracked_stone_bricks: ['stone_bricks'],
  cracked_deepslate_bricks: ['deepslate_bricks'],
  cracked_nether_bricks: ['nether_bricks'],
  quartz: ['nether_quartz_ore'],
  sponge: ['wet_sponge'],
  dried_kelp: ['kelp'],
  lime_dye: ['sea_pickle'],
  green_dye: ['cactus'],
  baked_potato: ['potato'],
  cooked_beef: ['beef'],
  cooked_porkchop: ['porkchop'],
  cooked_chicken: ['chicken'],
  cooked_mutton: ['mutton'],
  cooked_rabbit: ['rabbit'],
  cooked_cod: ['cod'],
  cooked_salmon: ['salmon'],
};

// Fuel: how many items each fuel item can smelt (in priority order).
export const FUEL_ITEMS: ReadonlyArray<readonly [string, number]> = [
  ['coal', 8],
  ['charcoal', 8],
];
// Wood-based fuels (logs and planks) smelt 1.5 items; sticks 0.5.
export const WOOD_FUEL_PER_ITEM = 1.5;

// Known output name or input/alias -> output item.
export const SMELT_ALIASES: Readonly<Record<string, string>> = {
  iron: 'iron_ingot', gold: 'gold_ingot', copper: 'copper_ingot',
  sand: 'glass', steak: 'cooked_beef', pork: 'cooked_porkchop',
  potato: 'baked_potato', cobblestone: 'stone',
  clay: 'terracotta',
};

const SMELT_VERB = /\b(smelt|cook|bake|roast|fry|melt)\b/i;

export interface SmeltRequest {
  readonly item: string;
  readonly count: number;
}

// Resolves a smelt request from a message; returns null if nothing matches.
export function resolveSmeltRequest(message: string): SmeltRequest | null {
  const text = message.toLowerCase();
  if (!SMELT_VERB.test(text)) return null;
  const words = text.match(/[a-z0-9]+/g) ?? [];
  const numWord = words.find((w) => /^\d{1,2}$/.test(w));
  const count = numWord ? Math.min(Math.max(parseInt(numWord, 10), 1), 16) : 1;
  for (const len of [3, 2, 1]) {
    for (let i = 0; i + len <= words.length; i++) {
      const cand = words.slice(i, i + len).join('_');
      if (SMELT_RECIPES[cand]) return { item: cand, count };
      const viaInput = Object.entries(SMELT_RECIPES).find(([, ins]) => ins.includes(cand));
      if (viaInput) return { item: viaInput[0], count };
      const alias = SMELT_ALIASES[cand];
      if (alias) return { item: alias, count };
    }
  }
  return null;
}
