import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreImpacts, findActual, actualDirection } from '../server/backtest.js';

const actuals = [
  { asset: 'Brent', match: 'brent', changePct: -5.2, flatWithin: 1.5 },
  { asset: 'Crude', match: String.raw`\b(crude|oil)\b`, exclude: 'stock|equit|producer', changePct: -5.2, flatWithin: 1.5 },
  { asset: 'S&P 500', match: String.raw`s&p\s?500`, exclude: 'sector|energy', changePct: 1.05, flatWithin: 0.5 },
  { asset: '10y', match: '10-year.*yield', changeBp: 3, flatWithin: 5 },
];

test('actual direction respects the flat band', () => {
  assert.equal(actualDirection({ changePct: -5.2, flatWithin: 1.5 }), 'down');
  assert.equal(actualDirection({ changeBp: 3, flatWithin: 5 }), 'flat');
  assert.equal(actualDirection({}), null);
});

test('matching uses include and exclude patterns', () => {
  assert.equal(findActual('Brent crude', actuals).asset, 'Brent');
  assert.equal(findActual('Global crude oil prices', actuals).asset, 'Crude');
  assert.equal(findActual('Oil producers (Exxon, Chevron)', actuals), null);
  assert.equal(findActual('S&P 500 energy sector', actuals), null);
  assert.equal(findActual('S&P 500', actuals).asset, 'S&P 500');
});

test('scoring counts hits, skips volatile/unmatched, weights by likelihood', () => {
  const s = scoreImpacts(
    [
      { asset: 'Brent crude', direction: 'down', likelihood: 'high' },
      { asset: 'S&P 500', direction: 'down', likelihood: 'low' },
      { asset: 'US 10-year Treasury yield', direction: 'flat', likelihood: 'medium' },
      { asset: 'VIX', direction: 'up', likelihood: 'high' },
      { asset: 'Brent crude', direction: 'volatile', likelihood: 'high' },
    ],
    actuals,
  );
  assert.equal(s.scored, 3);
  assert.equal(s.hits, 2);
  assert.equal(s.weightedHitRate, (3 + 2) / (3 + 1 + 2));
  assert.equal(s.rows[3].note, 'no actual data for this asset');
  assert.match(s.rows[4].note, /not scored/);
});
