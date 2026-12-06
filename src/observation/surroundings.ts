/**
 * Surroundings summary for the language model.
 *
 * Groups notable blocks near the bot into categories (doors, beds, chests, crops, ores, water ...)
 * and describes each with a count, the nearest positions, distance and compass direction.
 * Pure helpers: the live adapter supplies the scanned blocks.
 */
import type { Position } from '../domain/types.js';

export interface ScannedBlock {
  readonly name: string;
  readonly position: Position;
}

export const SURROUNDING_CATEGORIES: ReadonlyArray<readonly [string, RegExp]> = [
  ['door', /_door$/],
  ['trapdoor', /_trapdoor$/],
  ['fence_gate', /_fence_gate$/],
  ['bed', /_bed$/],
  ['chest', /^(chest|trapped_chest|barrel|ender_chest)$|_shulker_box$/],
  ['crafting_table', /^crafting_table$/],
  ['furnace', /^(furnace|blast_furnace|smoker)$/],
  ['workstation', /^(anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|smithing_table|grindstone|stonecutter|loom|cartography_table|fletching_table|lectern|composter|cauldron)$/],
  ['lever/button', /^lever$|_button$/],
  ['torch/light', /torch$|lantern$|^glowstone$|^campfire$/],
  ['crops', /^(wheat|carrots|potatoes|beetroots|melon|pumpkin|sugar_cane|sweet_berry_bush)$/],
  ['farmland', /^farmland$/],
  ['ore', /_ore$|^ancient_debris$/],
  ['tree log', /_log$/],
  ['water', /^water$/],
  ['lava', /^lava$/],
  ['glass/window', /glass(_pane)?$/],
];

export function categoryOf(blockName: string): string | null {
  for (const [label, re] of SURROUNDING_CATEGORIES) if (re.test(blockName)) return label;
  return null;
}

// Compass direction from `from` to `to` (Minecraft: -z = north, +x = east).
export function compassDirection(from: Position, to: Position): string {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dy = to.y - from.y;
  let dir = '';
  if (Math.abs(dz) >= 1) dir += dz < 0 ? 'north' : 'south';
  if (Math.abs(dx) >= 1) dir += dz !== 0 && Math.abs(dz) >= 1 ? (dx > 0 ? '-east' : '-west') : dx > 0 ? 'east' : 'west';
  if (!dir) dir = 'here';
  if (dy >= 2) dir += ', above';
  else if (dy <= -2) dir += ', below';
  return dir;
}

export function summarizeSurroundings(origin: Position, blocks: readonly ScannedBlock[], maxPerCategory = 3): string[] {
  const groups = new Map<string, ScannedBlock[]>();
  for (const b of blocks) {
    const cat = categoryOf(b.name);
    if (!cat) continue;
    // Two-block-tall doors/beds: count each object once.
    const list = groups.get(cat) ?? [];
    const dup = list.some(
      (o) => o.name === b.name && Math.abs(o.position.x - b.position.x) + Math.abs(o.position.y - b.position.y) + Math.abs(o.position.z - b.position.z) <= 1,
    );
    if (!dup) list.push(b);
    groups.set(cat, list);
  }
  const dist = (p: Position) => Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z);
  const lines: string[] = [];
  for (const [cat, list] of groups) {
    list.sort((a, b) => dist(a.position) - dist(b.position));
    const nearest = list
      .slice(0, maxPerCategory)
      .map((b) => `${b.name} at (${b.position.x}, ${b.position.y}, ${b.position.z}) ${dist(b.position).toFixed(0)}m ${compassDirection(origin, b.position)}`)
      .join('; ');
    lines.push(`- ${cat} x${list.length}: ${nearest}`);
  }
  return lines;
}
