import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCraftRequest } from '../../src/skills/craft-intent.js';
import { extractMemoryCandidate } from '../../src/conversation/candidate-extractor.js';

const known = new Set(['wooden_axe', 'stone_axe', 'iron_pickaxe', 'wooden_pickaxe', 'crafting_table', 'torch', 'stick', 'chest']);
const isKnown = (n: string) => known.has(n);
const none = () => 0;

test('make a axe with that woods -> wooden_axe', () => {
  assert.deepEqual(resolveCraftRequest('make a axe with that woods', isKnown, none), { item: 'wooden_axe', count: 1 });
});
test('the best available tier is chosen', () => {
  assert.deepEqual(resolveCraftRequest('craft an axe', isKnown, (n) => (n === 'cobblestone' ? 5 : 0)), { item: 'stone_axe', count: 1 });
});
test('count and tiered tools', () => {
  assert.deepEqual(resolveCraftRequest('make 4 torches', isKnown, none), { item: 'torch', count: 4 });
  assert.deepEqual(resolveCraftRequest('make iron pickaxe', isKnown, none), { item: 'iron_pickaxe', count: 1 });
});
test('null without a craft verb', () => {
  assert.equal(resolveCraftRequest('do you know how to axe', isKnown, none), null);
});
test('craft command does not produce a memory candidate', () => {
  assert.equal(extractMemoryCandidate('make a axe with that woods'), null);
});

test('multi-word block name resolves by the longest match', () => {
  const k = new Set(['stone', 'stone_bricks', 'chiseled_stone_bricks']);
  assert.deepEqual(resolveCraftRequest('make 3 stone bricks', (n) => k.has(n), () => 0), { item: 'stone_bricks', count: 3 });
  assert.deepEqual(resolveCraftRequest('craft stone brick', (n) => k.has(n), () => 0), { item: 'stone_bricks', count: 1 });
});

import { resolveSmeltRequest } from '../../src/skills/smelt-data.js';
test('smelt request resolves', () => {
  assert.deepEqual(resolveSmeltRequest('smelt 8 iron'), { item: 'iron_ingot', count: 8 });
  assert.deepEqual(resolveSmeltRequest('cook 3 beef'), { item: 'cooked_beef', count: 3 });
  assert.deepEqual(resolveSmeltRequest('smelt raw iron'), { item: 'iron_ingot', count: 1 });
  assert.equal(resolveSmeltRequest('make an axe'), null);
  assert.equal(extractMemoryCandidate('smelt 8 iron'), null);
});

import { isLookedAtMineRequest, resolveMineRequest } from '../../src/skills/look-intent.js';
test('looked-at block and mining requests', () => {
  assert.equal(isLookedAtMineRequest('take that log which im looking'), true);
  assert.equal(isLookedAtMineRequest('break that block'), true);
  assert.equal(isLookedAtMineRequest('make an axe'), false);
  const k = new Set(['stone', 'iron_ore', 'dirt']);
  assert.deepEqual(resolveMineRequest('mine 5 stone', (b) => k.has(b)), { block: 'stone', count: 5 });
  assert.deepEqual(resolveMineRequest('dig iron ore', (b) => k.has(b)), { block: 'iron_ore', count: 1 });
  assert.deepEqual(resolveMineRequest('mine 3 iron', (b) => k.has(b)), { block: 'iron_ore', count: 3 });
});
