/**
 * Backtest scoring: compare a market brief's predicted impacts with what actually happened.
 *
 * actual: { asset, match: "regex", exclude?: "regex", from, to, changePct?, changeBp?, flatWithin, unit, source }
 *   changePct (prices/indices, %) or changeBp (yields, basis points). |change| <= flatWithin counts as "flat".
 * An impact is scored against the first actual whose `match` hits its asset name (and `exclude` doesn't).
 * Only up/down/flat predictions are scored; "volatile" and unmatched assets are listed as unscored.
 */

export function actualDirection(a) {
  const change = a.changeBp ?? a.changePct;
  if (typeof change !== 'number') return null;
  if (Math.abs(change) <= (a.flatWithin ?? 0)) return 'flat';
  return change > 0 ? 'up' : 'down';
}

export function findActual(asset, actuals) {
  return actuals.find((a) => new RegExp(a.match, 'i').test(asset) && !(a.exclude && new RegExp(a.exclude, 'i').test(asset))) ?? null;
}

const LIKELIHOOD_WEIGHT = { low: 1, medium: 2, high: 3 };

export function scoreImpacts(impacts = [], actuals = []) {
  const rows = impacts.map((i) => {
    const actual = findActual(String(i.asset ?? ''), actuals);
    const dir = actual ? actualDirection(actual) : null;
    const scorable = Boolean(actual && dir && ['up', 'down', 'flat'].includes(i.direction));
    return {
      asset: i.asset,
      predicted: i.direction,
      magnitude: i.magnitude,
      likelihood: i.likelihood,
      matched: actual?.asset ?? null,
      actual: dir,
      change: actual ? (actual.changeBp !== undefined ? `${actual.changeBp > 0 ? '+' : ''}${actual.changeBp} bp` : `${actual.changePct > 0 ? '+' : ''}${actual.changePct}%`) : null,
      hit: scorable ? i.direction === dir : null,
      note: !actual ? 'no actual data for this asset' : !scorable ? `"${i.direction}" is not scored` : '',
    };
  });
  const scored = rows.filter((r) => r.hit !== null);
  const hits = scored.filter((r) => r.hit);
  const w = (r) => LIKELIHOOD_WEIGHT[r.likelihood] ?? 1;
  const weightTotal = scored.reduce((s, r) => s + w(r), 0);
  return {
    rows,
    scored: scored.length,
    hits: hits.length,
    hitRate: scored.length ? hits.length / scored.length : null,
    // confidence-weighted: a wrong "high" costs three times a wrong "low"
    weightedHitRate: weightTotal ? hits.reduce((s, r) => s + w(r), 0) / weightTotal : null,
  };
}
