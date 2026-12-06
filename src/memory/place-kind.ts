/**
 * Place-kind helpers: group place names by meaning ("your house" ~ "our main base")
 * and derive a clean entity name from a player's sentence.
 */
export const PLACE_KIND_GROUPS: Readonly<Record<string, readonly string[]>> = {
  home: ['home', 'house', 'base', 'camp', 'shelter', 'hut'],
  bed: ['bed'],
  farm: ['farm', 'field', 'crops'],
  mine: ['mine', 'cave', 'quarry'],
  storage: ['storage', 'stash'],
};

// Returns the first place kind mentioned in the text, or null.
export function placeKindOf(text: string): string | null {
  const lower = text.toLowerCase();
  let best: { kind: string; index: number } | null = null;
  for (const [kind, words] of Object.entries(PLACE_KIND_GROUPS)) {
    for (const w of words) {
      const m = new RegExp(`\\b${w}s?\\b`).exec(lower);
      if (m && (best === null || m.index < best.index)) best = { kind, index: m.index };
    }
  }
  return best?.kind ?? null;
}

// "remember this place where I am standing is your house and ..." -> "your house".
export function cleanPlaceName(message: string): string {
  let name = message.trim().replace(/[.!?]+$/, '');
  name = name.replace(/^(please\s+)?(remember|save|mark|note)(\s+that)?\s+/i, '');
  name = name.replace(
    /^(this|here|there)(\s+(place|location|spot|area))?(\s+where\s+(i|we)\s*('?m|\s+am|\s+are)\s+standing)?\s+(is|are)\s+/i,
    '',
  );
  name = name.replace(/^(here|there)\s+(is|are)\s+/i, '');
  name = name.split(/\s+(and|but|so)\s+/i)[0] ?? name;
  name = name.trim();
  return (name || message.trim()).slice(0, 40);
}
