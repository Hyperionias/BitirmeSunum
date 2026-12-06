/**
 * Skill prompt templates.
 *
 * This module describes, for each allowed skill, the argument contract given to the model,
 * matching response-schema.ts exactly.
 * Input: skill name. Output: the corresponding PromptTemplate (system and user prompt).
 * Role in the project: make the language model produce only entity-ID (ent_) based
 * arguments; raw coordinates or undefined tool names are never described.
 */
import type { SkillContext, SkillName } from '../skills/contracts.js';
import type { AgentResponse } from './response-schema.js';

// Template holding the system and user prompts for a skill.
export interface PromptTemplate {
  readonly systemPrompt: string;
  // The user prompt is derived from the skill context and the previous response.
  readonly userPrompt: (context: SkillContext, response: AgentResponse) => string;
}

// Shared schema reminder for all templates: no fields outside the schema.
const SCHEMA_RULE =
  'Respond only with the agent JSON schema. Never output raw coordinates (x, y, z) or tool names; ' +
  'refer to targets only by approved entity IDs (ent_...).';

// Returns the prompt template for a skill name; unknown names throw.
export function getSkillPromptTemplate(skillName: SkillName): PromptTemplate {
  switch (skillName) {
    case 'follow_player':
      return followPlayerPromptTemplate;
    case 'go_to':
      return goToPromptTemplate;
    case 'collect_oak':
      return collectOakPromptTemplate;
    case 'craft':
      return craftPromptTemplate;
    case 'smelt':
      return smeltPromptTemplate;
    case 'mine_block':
      return mineBlockPromptTemplate;
    case 'eat':
      return eatPromptTemplate;
    case 'place_block':
      return placeBlockPromptTemplate;
    case 'chest_transfer':
      return chestTransferPromptTemplate;
    case 'attack':
      return attackPromptTemplate;
    case 'sleep':
      return sleepPromptTemplate;
    case 'equip':
      return equipPromptTemplate;
    case 'give_item':
      return giveItemPromptTemplate;
    case 'use_block':
      return useBlockPromptTemplate;
    case 'farm':
      return farmPromptTemplate;
    case 'fish':
      return fishPromptTemplate;
    case 'build':
      return buildPromptTemplate;
    case 'pickup_items':
      return pickupItemsPromptTemplate;
    case 'find':
      return findPromptTemplate;
    case 'look_at':
      return lookAtPromptTemplate;
    case 'approach':
      return approachPromptTemplate;
    case 'forget_memory':
      return forgetMemoryPromptTemplate;
    case 'unequip':
      return unequipPromptTemplate;
    case 'set_behavior':
      return setBehaviorPromptTemplate;
    case 'deposit':
      return depositPromptTemplate;
    default:
      throw new Error(`Unsupported skill name: ${skillName}`);
  }
}

// Full schema-compatible skill argument guide appended to the system prompt.
export function buildSkillArgumentGuide(): string {
  return [
    '## Skill argument contract (must match the response schema)',
    ...(['follow_player', 'go_to', 'collect_oak', 'craft', 'smelt', 'mine_block', 'eat', 'place_block', 'chest_transfer', 'attack', 'sleep', 'equip', 'give_item', 'use_block', 'farm', 'fish', 'build', 'pickup_items', 'set_behavior', 'unequip', 'forget_memory', 'approach', 'look_at', 'find', 'deposit'] as const).map(
      (name) => `- ${name}: ${getSkillPromptTemplate(name).systemPrompt}`,
    ),
    '- stop / none: "action_args": {}',
    SCHEMA_RULE,
  ].join('\n');
}

// Follow-player skill: no arguments; the application selects the authorized player.
const followPlayerPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "follow_player" with "action_args": {}. The authorized player is selected by the application.',
  userPrompt: () => 'Follow the authorized player. Use "action_args": {}.',
};

// Go to an approved entity: only target_entity_id.
const goToPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "go_to" with "action_args": { "target_entity_id": "ent_..." }. ' +
    'The target must be an approved entity from the provided memory context.',
  userPrompt: (_context, response) => {
    const targetId = (response.action_args as Record<string, unknown>)['target_entity_id'];
    return typeof targetId === 'string'
      ? `Navigate to approved entity ${targetId}.`
      : 'No approved target entity was provided; do not move and say you do not know the location.';
  },
};

// Wood collection skill: only a positive integer count.
const collectOakPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "collect_oak" with "action_args": { "count": <positive integer> }.',
  userPrompt: (_context, response) => {
    const count = (response.action_args as Record<string, unknown>)['count'];
    const safeCount = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 1;
    return `Collect ${safeCount} visible oak log(s).`;
  },
};

// Deposit-to-chest skill: only chest_entity_id.
const depositPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "deposit" with "action_args": { "chest_entity_id": "ent_..." }. ' +
    'The chest must be an approved chest entity from the provided memory context.',
  userPrompt: (_context, response) => {
    const chestId = (response.action_args as Record<string, unknown>)['chest_entity_id'];
    return typeof chestId === 'string'
      ? `Deposit collected logs into approved chest ${chestId}.`
      : 'No approved chest entity was provided; do not deposit and say you do not know a chest.';
  },
};

// Crafting skill: Minecraft item name (snake_case) and positive integer count.
const craftPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "craft" with "action_args": { "item": "<minecraft_item_name>", "count": <positive integer> } ' +
    '(e.g. "wooden_axe", "crafting_table", "stick").',
  userPrompt: (_context, response) => {
    const args = response.action_args as Record<string, unknown>;
    const item = typeof args['item'] === 'string' ? args['item'] : 'unknown';
    const count = typeof args['count'] === 'number' && Number.isInteger(args['count']) && args['count'] > 0 ? args['count'] : 1;
    return `Craft ${count} ${item}.`;
  },
};

// Furnace smelting/cooking skill: output item name and positive integer count.
const smeltPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "smelt" with "action_args": { "item": "<output_item_name>", "count": <positive integer, max 16> } ' +
    '(e.g. "iron_ingot", "glass", "cooked_beef").',
  userPrompt: (_context, response) => {
    const args = response.action_args as Record<string, unknown>;
    const item = typeof args['item'] === 'string' ? args['item'] : 'unknown';
    const count = typeof args['count'] === 'number' && Number.isInteger(args['count']) && args['count'] > 0 ? args['count'] : 1;
    return `Smelt ${count} ${item} in a furnace.`;
  },
};

// Block mining skill: block name and positive integer count.
const mineBlockPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "mine_block" with "action_args": { "block": "<minecraft_block_name>", "count": <positive integer, max 32> } ' +
    '(e.g. "stone", "iron_ore", "dirt").',
  userPrompt: (_context, response) => {
    const args = response.action_args as Record<string, unknown>;
    const block = typeof args['block'] === 'string' ? args['block'] : 'unknown';
    const count = typeof args['count'] === 'number' && Number.isInteger(args['count']) && args['count'] > 0 ? args['count'] : 1;
    return `Mine ${count} ${block}.`;
  },
};

// Eat skill: optional food item name; otherwise the best safe food is chosen.
const eatPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "eat" with "action_args": {} (best safe food) or { "item": "<food_item_name>" }.',
  userPrompt: (_context, response) => {
    const item = (response.action_args as Record<string, unknown>)['item'];
    return typeof item === 'string' ? `Eat ${item}.` : 'Eat the best available food.';
  },
};

// Place-block skill: block/item name; crafted first if missing.
const placeBlockPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "place_block" with "action_args": { "block": "<item_name>" }. It crafts the block first if missing ' +
    'and places it where the player is looking (or next to the bot).',
  userPrompt: (_context, response) => {
    const block = (response.action_args as Record<string, unknown>)['block'];
    return `Place ${typeof block === 'string' ? block : 'the block'}.`;
  },
};

// General chest transfer: put/take any item ("all" allowed) with the looked-at or nearest chest.
const chestTransferPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "chest_transfer" with "action_args": { "direction": "put" | "take", "item": "<item_name>" | "all", "count"?: <positive integer> }.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `${a['direction'] === 'take' ? 'Take' : 'Put'} ${typeof a['count'] === 'number' ? a['count'] : 'all'} ${String(a['item'] ?? 'all')}.`;
  },
};

// Attack/hunt skill: mob type id or "hostile", optional count 1-16.
const attackPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "attack" with "action_args": { "target": "<mob_type_id>" | "hostile", "count"?: <1-16> } ' +
    '(e.g. "zombie", "cow", "pig"). Never targets players, villagers, golems or pets.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `Attack ${typeof a['count'] === 'number' ? a['count'] : 1} ${String(a['target'] ?? 'hostile')}.`;
  },
};

// Sleep skill: no arguments; only at night or during a thunderstorm.
const sleepPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "sleep" with "action_args": {} (only works at night or during a thunderstorm).',
  userPrompt: () => 'Sleep in a nearby bed.',
};

// Equip skill: item name and optional slot.
const equipPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "equip" with "action_args": { "item": "<item_name>", "slot"?: "hand" | "off-hand" | "head" | "torso" | "legs" | "feet" } ' +
    '(armor slots are detected automatically).',
  userPrompt: (_context, response) => `Equip ${String((response.action_args as Record<string, unknown>)['item'] ?? 'the item')}.`,
};

// Give-item skill: item name or "all", optional count.
const giveItemPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "give_item" with "action_args": { "item": "<item_name>" | "all", "count"?: <positive integer> }.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `Give ${typeof a['count'] === 'number' ? a['count'] : 'all'} ${String(a['item'] ?? 'all')} to the player.`;
  },
};

// Use-block skill: activates the block the player is looking at.
const useBlockPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "use_block" with "action_args": {} (activates the block the player is looking at).',
  userPrompt: () => 'Use the block the player is looking at.',
};

// Farm skill: harvest or plant a crop.
const farmPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "farm" with "action_args": { "mode": "harvest" | "plant", "crop": "wheat" | "carrots" | "potatoes" | "beetroots", "count"?: <1-64> }.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `${a['mode'] === 'plant' ? 'Plant' : 'Harvest'} ${String(a['crop'] ?? 'wheat')}.`;
  },
};

// Fish skill: number of catches.
const fishPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "fish" with "action_args": { "count": <1-16> }.',
  userPrompt: (_context, response) => `Catch ${String((response.action_args as Record<string, unknown>)['count'] ?? 1)} fish.`,
};

// Build skill: shape, block and optional size (1-8 each).
const buildPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "build" with "action_args": { "shape": "pillar" | "wall" | "floor" | "shelter" | "bridge", "block": "<item_name>", ' +
    '"width"?: <1-8>, "height"?: <1-8>, "length"?: <1-8> }.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `Build a ${String(a['shape'] ?? 'wall')} of ${String(a['block'] ?? 'cobblestone')}.`;
  },
};

// Pickup skill: optional radius 1-16.
const pickupItemsPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "pickup_items" with "action_args": {} or { "radius": <1-16> }.',
  userPrompt: () => 'Pick up the dropped items nearby.',
};

// Background behavior toggle.
const setBehaviorPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "set_behavior" with "action_args": { "behavior": "self_defense" | "auto_eat", "enabled": true | false }.',
  userPrompt: (_context, response) => {
    const a = response.action_args as Record<string, unknown>;
    return `Turn ${String(a['behavior'] ?? 'self_defense')} ${a['enabled'] === false ? 'off' : 'on'}.`;
  },
};

// Unequip skill: optional slot (default "armor").
const unequipPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "unequip" with "action_args": {} (all armor) or { "slot": "all"|"armor"|"head"|"torso"|"legs"|"feet"|"hand"|"off-hand" }.',
  userPrompt: (_context, response) => {
    const slot = (response.action_args as Record<string, unknown>)['slot'];
    return `Take off ${typeof slot === 'string' ? slot : 'armor'}.`;
  },
};

// Forget-memory skill: "all" or an approved entity ID.
const forgetMemoryPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "forget_memory" with "action_args": { "target": "all" } or { "target": "ent_..." } (an approved entity ID).',
  userPrompt: (_context, response) => `Forget ${String((response.action_args as Record<string, unknown>)['target'])}.`,
};

// Approach skill: walk to a perceived block kind/id, "looked_at" or "player".
const approachPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "approach" with "action_args": { "target": "chest" | "bed" | "furnace" | "door" | "crafting_table" | "water" | "<block_id>" | "looked_at" | "player" }.',
  userPrompt: (_context, response) => `Walk to ${String((response.action_args as Record<string, unknown>)['target'])}.`,
};

// Look-at skill: "player" (default), "looked_at" or a block kind.
const lookAtPromptTemplate: PromptTemplate = {
  systemPrompt: 'Use "action": "look_at" with "action_args": {} (the player) or { "target": "player" | "looked_at" | "<block kind/id>" }.',
  userPrompt: (_context, response) => `Look at ${String((response.action_args as Record<string, unknown>)['target'] ?? 'player')}.`,
};

// Find skill: search/explore for a target and walk to it.
const findPromptTemplate: PromptTemplate = {
  systemPrompt:
    'Use "action": "find" with "action_args": { "target": "cave" | "village" | "water" | "lava" | "tree" | "ore" | "<block_id>" | "<mob type>", "radius"?: 16-256 }.',
  userPrompt: (_context, response) => `Find ${String((response.action_args as Record<string, unknown>)['target'])}.`,
};
