/**
 * Recognizes phrases referring to what the player is looking at, and mine requests.
 */
export const LOOK_REFERENCE =
  /\b(looking|look at|i'?m looking|that one|this one|that block|this block|that log|this log|that tree|this tree)\b/i;

const MINE_VERB =
  /\b(mine|dig|break|take|get|chop|cut|collect|harvest)\b/i;

// Does the message mean "mine/take the block I'm looking at"?
export function isLookedAtMineRequest(message: string): boolean {
  return LOOK_REFERENCE.test(message) && MINE_VERB.test(message);
}

// "mine 5 stone" -> { block, count }; block name is validated against the registry.
export function resolveMineRequest(
  message: string,
  isKnownBlock: (name: string) => boolean,
): { block: string; count: number } | null {
  const text = message.toLowerCase();
  if (!/\b(mine|dig)\b/i.test(text)) return null;
  const words = text.match(/[a-z0-9]+/g) ?? [];
  const numWord = words.find((w) => /^\d{1,2}$/.test(w));
  const count = numWord ? Math.min(Math.max(parseInt(numWord, 10), 1), 32) : 1;
  const aliases: Record<string, string> = {
    iron: 'iron_ore', coal: 'coal_ore', diamond: 'diamond_ore', gold: 'gold_ore',
  };
  for (const len of [3, 2, 1]) {
    for (let i = 0; i + len <= words.length; i++) {
      const cand = words.slice(i, i + len).join('_');
      if (cand.length > 2 && isKnownBlock(cand)) return { block: cand, count };
      const a = aliases[cand];
      if (a && isKnownBlock(a)) return { block: a, count };
    }
  }
  return null;
}
