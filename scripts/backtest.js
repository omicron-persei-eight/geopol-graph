// Backtest the market brief on past news.
//   node scripts/backtest.js backtests/2026-11-25-tariffs-iran.json      (uses ANTHROPIC_API_KEY; costs a few cents per brief)
//   AI_PROVIDER=mock node scripts/backtest.js <case.json>                (plumbing check, no API calls)
//
// The case file holds stories written ONLY from reporting dated on or before `asOf`, the briefs to run,
// and the realized market moves over the horizon. Briefs run in backtest mode (asOf, no web search),
// directly against the model: no database, accounts or quota. Results go to backtests/results/.
import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DualMatrix } from '../src/model/DualMatrix.js';
import { marketBrief } from '../server/market.js';
import { scoreImpacts } from '../server/backtest.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/backtest.js <case.json>');
  process.exit(1);
}
const kase = JSON.parse(await readFile(file, 'utf8'));
const model = DualMatrix.fromSparse({ stories: kase.stories, links: kase.links ?? [] });
const pct = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);

const results = [];
for (const target of kase.briefs) {
  const label = target.storyId ?? `${target.source} × ${target.target}`;
  process.stdout.write(`\n▶ ${label}: briefing as of ${kase.asOf}, horizon ${kase.horizon}… `);
  const t0 = Date.now();
  const res = await marketBrief(model, { ...target, horizon: kase.horizon, asOf: kase.asOf, useWebSearch: false });
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s (${res.model})`);
  if (!res.brief) {
    console.log('  Unstructured reply, not scored.');
    results.push({ target, response: res, score: null });
    continue;
  }
  const score = scoreImpacts(res.brief.impacts, kase.actuals);
  console.log(`  BLUF: ${res.brief.bluf}`);
  console.table(score.rows.map((r) => ({ asset: r.asset, pred: `${r.predicted} (${r.magnitude}, ${r.likelihood})`, actual: r.actual ? `${r.actual} ${r.change}` : '—', hit: r.hit === null ? '' : r.hit ? '✓' : '✗' })));
  console.log(`  Direction hits: ${score.hits}/${score.scored} (${pct(score.hitRate)}), confidence-weighted ${pct(score.weightedHitRate)}`);
  results.push({ target, response: res, score });
}

const all = results.flatMap((r) => r.score?.rows ?? []).filter((r) => r.hit !== null);
const total = { scored: all.length, hits: all.filter((r) => r.hit).length };
console.log(`\nOverall: ${total.hits}/${total.scored} direction calls right (${pct(total.scored ? total.hits / total.scored : null)}).`);
if (kase.confounders?.length) console.log(`Confounders in the window: ${kase.confounders.join('; ')}`);

if (results.every((r) => r.response?.mode === 'mock')) {
  console.log('Mock run: plumbing check only, results not saved.');
  process.exit(0);
}

const outDir = path.join(path.dirname(file), 'results');
await mkdir(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = path.join(outDir, `${path.basename(file, '.json')}--${results[0]?.response?.model ?? 'unknown'}--${stamp}.json`);
await writeFile(out, JSON.stringify({ case: kase.name, asOf: kase.asOf, horizon: kase.horizon, ranAt: new Date().toISOString(), total, results }, null, 2));
console.log(`Saved ${out}`);
