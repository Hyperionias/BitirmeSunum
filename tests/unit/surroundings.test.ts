import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryOf, compassDirection, summarizeSurroundings } from '../../src/observation/surroundings.js';

test('categoryOf groups notable blocks', () => {
  assert.equal(categoryOf('oak_door'), 'door');
  assert.equal(categoryOf('red_bed'), 'bed');
  assert.equal(categoryOf('barrel'), 'chest');
  assert.equal(categoryOf('stone'), null);
});

test('compassDirection uses Minecraft axes', () => {
  assert.equal(compassDirection({ x: 0, y: 64, z: 0 }, { x: 0, y: 64, z: -5 }), 'north');
  assert.equal(compassDirection({ x: 0, y: 64, z: 0 }, { x: 4, y: 64, z: 3 }), 'south-east');
  assert.equal(compassDirection({ x: 0, y: 64, z: 0 }, { x: -3, y: 70, z: 0 }), 'west, above');
});

test('summarizeSurroundings counts two-block doors once and lists nearest first', () => {
  const lines = summarizeSurroundings({ x: 0, y: 64, z: 0 }, [
    { name: 'oak_door', position: { x: 2, y: 64, z: 0 } },
    { name: 'oak_door', position: { x: 2, y: 65, z: 0 } },
    { name: 'chest', position: { x: -6, y: 64, z: 0 } },
    { name: 'chest', position: { x: 1, y: 64, z: 1 } },
    { name: 'stone', position: { x: 1, y: 63, z: 0 } },
  ]);
  assert.equal(lines.length, 2);
  assert.match(lines.find((l) => l.includes('door'))!, /door x1/);
  assert.match(lines.find((l) => l.includes('chest'))!, /chest x2: chest at \(1, 64, 1\)/);
});
