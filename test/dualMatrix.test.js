import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DualMatrix, ModelError } from '../src/model/DualMatrix.js';

const build = () => {
  const m = new DualMatrix();
  for (const id of ['a', 'b', 'c']) m.addStory({ id, title: id.toUpperCase(), tags: ['x', id] });
  return m;
};

test('add grows both matrices to N×N', () => {
  const m = build();
  assert.equal(m.influence.length, 3);
  assert.ok(m.influence.every((r) => r.length === 3));
  assert.ok(m.affinity.every((r) => r.length === 3));
});

test('requires a title and unique id', () => {
  const m = build();
  assert.throws(() => m.addStory({ title: '  ' }), ModelError);
  assert.throws(() => m.addStory({ id: 'a', title: 'dup' }), /exists/);
});

test('setLink: influence is directed, affinity symmetric, values clamped', () => {
  const m = build();
  m.setLink('a', 'b', { influenceAB: 2, influenceBA: -0.4, affinity: 1.5, note: 'n' });
  assert.equal(m.influence[0][1], 1);
  assert.equal(m.influence[1][0], -0.4);
  assert.equal(m.affinity[0][1], 1);
  assert.equal(m.affinity[1][0], 1);
  assert.equal(m.getLink('b', 'a').note, 'n');
  assert.throws(() => m.setLink('a', 'a', {}), /itself/);
});

test('removeStory splices row and column and drops notes', () => {
  const m = build();
  m.setLink('a', 'c', { influenceAB: 0.5, note: 'keep?' });
  m.setLink('b', 'c', { affinity: 0.3 });
  m.removeStory('b');
  assert.equal(m.size, 2);
  assert.deepEqual(m.influence, [[0, 0.5], [0, 0]]);
  assert.equal(m.getLink('a', 'c').note, 'keep?');
  assert.equal(Object.keys(m.notes).some((k) => k.includes('b')), false);
});

test('edges lists each linked pair once', () => {
  const m = build();
  m.setLink('a', 'b', { influenceAB: 0.5 });
  m.setLink('c', 'a', { affinity: 0.2 });
  assert.equal(m.edges().length, 2);
  m.removeLink('a', 'b');
  assert.equal(m.edges().length, 1);
});

test('ripple composes signs across hops', () => {
  const m = build();
  m.setLink('a', 'b', { influenceAB: 0.8 });
  m.setLink('b', 'c', { influenceAB: -0.5 });
  const r = m.ripple('a', { hops: 2, decay: 1 });
  const c = r.find((x) => x.id === 'c');
  assert.ok(Math.abs(c.score - -0.4) < 1e-9, 'a escalates b, b dampens c => a dampens c');
  assert.equal(m.ripple('a', { hops: 1 }).find((x) => x.id === 'c'), undefined);
});

test('suggestLinks uses tag overlap for unlinked pairs only', () => {
  const m = build();
  const before = m.suggestLinks({ min: 0.1 });
  assert.equal(before.length, 3);
  m.setLink('a', 'b', { affinity: 0.1 });
  assert.equal(m.suggestLinks({ min: 0.1 }).length, 2);
});

test('round-trips through JSON; references are sanitized and deduped', () => {
  const m = build();
  m.updateStory('a', { references: [{ url: 'javascript:alert(1)' }, { url: 'https://x.org/1', title: 'One' }] });
  m.addReferences('a', [{ url: 'https://x.org/1' }, { url: 'https://x.org/2' }]);
  assert.deepEqual(m.getStory('a').references.map((r) => r.url), ['https://x.org/1', 'https://x.org/2']);
  const copy = new DualMatrix(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(copy.toJSON(), m.toJSON());
});

test('sparse round trip: toLinks -> fromSparse rebuilds identical matrices', () => {
  const m = build();
  m.setLink('c', 'a', { influenceAB: 0.4, influenceBA: -0.2, affinity: 0.5, note: 'why' });
  m.setLink('a', 'b', { note: 'only a note' });
  const links = m.toLinks();
  assert.equal(links.length, 2);
  const ca = links.find((l) => l.b === 'c');
  assert.deepEqual([ca.a, ca.influenceAB, ca.influenceBA], ['a', -0.2, 0.4], 'stored canonically with a < b');
  const back = DualMatrix.fromSparse({ stories: m.stories, links });
  assert.deepEqual(back.influence, m.influence);
  assert.deepEqual(back.affinity, m.affinity);
  assert.deepEqual(back.notes, m.notes);
});

test('linkRecord is null for an empty pair and fromSparse skips unknown stories', () => {
  const m = build();
  assert.equal(m.linkRecord('a', 'b'), null);
  const back = DualMatrix.fromSparse({ stories: m.stories, links: [{ a: 'a', b: 'zzz', affinity: 1 }] });
  assert.equal(back.edges().length, 0);
});
