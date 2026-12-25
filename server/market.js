import { requireAI, callClaude, extractJson, webSearchTool } from './claude.js';
import { collectSources } from './ai.js';

/**
 * Market brief: how a story (or the interaction of two stories) is likely to move markets,
 * written as a briefing to a principal by their economic and security advisers.
 *
 * Scope is deliberately impersonal: likely outcomes for markets, sectors and assets.
 * No buy/sell/hold calls, no allocation, nothing tailored to anyone's portfolio.
 */

export const MARKET_DISCLAIMER =
  'AI-generated scenario analysis for information only. Not investment advice or a recommendation to buy or sell any security. Markets can move in ways no scenario anticipates.';

const SYSTEM = `You are the principal's economic briefing team, meeting in the Situation Room:
- Treasury: financial stability, markets, sanctions, the dollar
- Council of Economic Advisers (CEA): macro, growth, inflation, historical evidence
- National Economic Council (NEC): sectors, companies, supply chains, jobs
- National Security Council (NSC): how the geopolitics is likely to unfold
You brief on how a geopolitical development is likely to move financial markets.

Style: bottom line up front. Plain English, short sentences, no jargon without a gloss. Give magnitudes as bands, not point targets. Where advisers would disagree, show the disagreement instead of averaging it away.

Rules:
- These are likely outcomes and scenarios with low/medium/high likelihood, not certainties. Say what would change the call.
- Describe market impact and exposure only. Never recommend buying, selling, holding, shorting or hedging anything, never suggest portfolio allocations, and never tailor anything to an individual's situation. If the question asks for personal investment advice, answer only the market-impact part and say you cannot advise on individual decisions.
- You may name indices, sectors, commodities, currencies, bond markets and well-known listed companies as examples of exposure.
- Stay politically even-handed: describe mechanisms, incentives and constraints, not who is right.
- Without web search, do not state current prices or levels, and do not assert events after your knowledge cutoff; reason about direction and mechanism.
- With web search, check current market reaction and reporting, and only cite URLs that appear in your search results.
- Reply with ONLY a JSON object, no prose before or after.`;

const SCHEMA = `{
  "bluf": "bottom line up front, 1-2 sentences",
  "marketRegime": "risk-off|risk-on|mixed|contained",
  "transmission": ["channel by which the event reaches markets, e.g. energy prices, shipping costs, sanctions, rates, safe-haven flows"],
  "impacts": [
    { "asset": "e.g. Brent crude, S&P 500 energy sector, US 10-year Treasury yield, EUR/USD, European defence stocks",
      "assetClass": "equities|rates|fx|commodities|credit|crypto",
      "direction": "up|down|volatile|flat",
      "magnitude": "small|moderate|large",
      "likelihood": "low|medium|high",
      "horizon": "days|weeks|months|years",
      "rationale": "one sentence" }
  ],
  "exposure": { "tailwinds": ["sectors or named companies likely to benefit, with why"], "headwinds": ["likely to be hurt, with why"] },
  "scenarios": [
    { "name": "short label", "likelihood": "low|medium|high", "marketPath": "what markets do in this scenario, 2-3 sentences", "signposts": ["observable sign"] }
  ],
  "analogues": [ { "event": "past episode", "year": "YYYY", "marketReaction": "what markets did, approximately", "fit": "why it does or doesn't apply now" } ],
  "theRoom": [ { "advisor": "Treasury|CEA|NEC|NSC", "view": "this adviser's take in 1-2 sentences, including any dissent" } ],
  "watchList": ["prices, data releases, dates or statements to watch"],
  "whatWouldChangeTheCall": "what would flip or strengthen the view",
  "confidence": "low|medium|high",
  "sources": [{ "url": "...", "title": "..." }]
}`;

const fmtStory = (s) =>
  `"${s.title}"${s.region ? ` [region: ${s.region}]` : ''}${s.tags?.length ? ` [tags: ${s.tags.join(', ')}]` : ''}${s.date ? ` [date: ${s.date}]` : ''}${s.summary ? `\n   summary: ${s.summary}` : ''}`;

const signed = (v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2));

/** Ripple from the model: which other stories this one pushes on (direction + rough size). */
function rippleLines(model, id, label) {
  return model
    .ripple(id, { hops: 3, decay: 0.6 })
    .slice(0, 6)
    .map((r) => `- (${label}) ${r.title}: ${signed(r.score)} ${r.score > 0 ? '(escalates)' : '(dampens)'}`);
}

export function buildMarketContext(model, { storyId, source, target }) {
  if (storyId) {
    const s = model.getStory(storyId);
    const neighbours = model.neighbors(storyId).slice(0, 12).map((n) => `- ${n.story.title} (influence out ${signed(n.link.influenceAB)}, in ${signed(n.link.influenceBA)}, affinity ${n.link.affinity.toFixed(2)})`);
    return {
      key: `story:${storyId}`,
      subject: `the development "${s.title}"`,
      block: `Development under review: ${fmtStory(s)}

Directly connected stories in the user's map:
${neighbours.join('\n') || '- none'}

Knock-on effects from the user's influence model (multi-hop ripple; + escalates, − dampens):
${rippleLines(model, storyId, 'downstream').join('\n') || '- none'}`,
      stories: [s],
    };
  }
  const a = model.getStory(source);
  const b = model.getStory(target);
  const l = model.getLink(source, target);
  const [x, y] = source < target ? [source, target] : [target, source];
  return {
    key: `edge:${x}|${y}`,
    subject: `the interaction between "${a.title}" and "${b.title}"`,
    block: `Story A: ${fmtStory(a)}
Story B: ${fmtStory(b)}

User-defined link: influence A → B ${signed(l.influenceAB)}, B → A ${signed(l.influenceBA)}, thematic affinity ${l.affinity.toFixed(2)}${l.note ? `\nUser's note on the link: ${l.note}` : ''}

Knock-on effects from the user's influence model (multi-hop ripple; + escalates, − dampens):
${[...rippleLines(model, source, 'from A'), ...rippleLines(model, target, 'from B')].join('\n') || '- none'}`,
    stories: [a, b],
  };
}

/**
 * asOf (YYYY-MM-DD, optional): backtest mode. The brief is written as if on that date, from the
 * stories as the user entered them, so it can be scored later against what markets actually did.
 * The caller must not combine it with web search (search results would leak later news).
 */
export async function marketBrief(model, { storyId, source, target, question = '', horizon = '3 months', useWebSearch = false, asOf }) {
  const mode = requireAI();
  const ctx = buildMarketContext(model, { storyId, source, target });

  if (mode === 'mock') return { key: ctx.key, ...mockBrief(ctx, horizon), ...(asOf ? { asOf } : {}) };

  const backtest = asOf
    ? `\nBACKTEST MODE: treat ${asOf} as today. Use only information available on or before ${asOf}. Do not use, hint at or mention anything you may know about later events or later market moves; if you are unsure whether something happened before ${asOf}, leave it out.\n`
    : '';

  const prompt = `Today's date: ${asOf ?? new Date().toISOString().slice(0, 10)}
Horizon for the brief: ${horizon}
${backtest}
${ctx.block}

${question ? `The principal's question: ${question}\n\n` : ''}Brief the principal on how ${ctx.subject} is likely to affect financial markets over the horizon: equities (indices and sectors), rates, currencies, commodities and credit where relevant. Give 4-8 impacts, 2-3 scenarios, 1-3 historical analogues, and one view from each adviser.
${useWebSearch ? 'Use web search to check the latest reporting and current market reaction, and list the pages you relied on in "sources".' : 'Leave "sources" empty.'}

Respond with JSON in exactly this shape:
${SCHEMA}`;

  const result = await callClaude({
    system: SYSTEM,
    prompt,
    tools: useWebSearch ? [webSearchTool({ maxUses: 5 })] : undefined,
    maxTokens: 12000, // a ceiling, not a cost: a full brief plus web-search turns overran 4000
  });

  const brief = extractJson(result.text);
  const sources = collectSources(brief?.sources, result);
  if (brief) delete brief.sources;
  return {
    key: ctx.key,
    model: result.model,
    mode,
    horizon,
    ...(asOf ? { asOf } : {}),
    brief,
    raw: brief ? undefined : result.text,
    sources,
    disclaimer: MARKET_DISCLAIMER,
    generatedAt: new Date().toISOString(),
  };
}

function mockBrief(ctx, horizon) {
  const title = ctx.stories.map((s) => s.title).join(' × ');
  return {
    model: 'mock',
    mode: 'mock',
    horizon,
    sources: [],
    disclaimer: MARKET_DISCLAIMER,
    generatedAt: new Date().toISOString(),
    brief: {
      bluf: `[MOCK] Over ${horizon}, "${title}" is most likely a contained risk-off event: energy up modestly, broad equities flat to slightly down.`,
      marketRegime: 'contained',
      transmission: ['Energy prices', 'Shipping and insurance costs', 'Safe-haven flows'],
      impacts: [
        { asset: 'Brent crude', assetClass: 'commodities', direction: 'up', magnitude: 'moderate', likelihood: 'medium', horizon: 'weeks', rationale: 'Supply-risk premium.' },
        { asset: 'S&P 500', assetClass: 'equities', direction: 'flat', magnitude: 'small', likelihood: 'medium', horizon: 'weeks', rationale: 'Shock is regional; earnings exposure is limited.' },
        { asset: 'US 10-year Treasury yield', assetClass: 'rates', direction: 'down', magnitude: 'small', likelihood: 'low', horizon: 'days', rationale: 'Brief safe-haven bid.' },
      ],
      exposure: { tailwinds: ['Energy producers', 'Defence contractors'], headwinds: ['Airlines', 'Container shippers with fixed-rate contracts'] },
      scenarios: [
        { name: 'Contained', likelihood: 'medium', marketPath: 'Risk premium fades within weeks.', signposts: ['Freight rates stabilise'] },
        { name: 'Escalation', likelihood: 'low', marketPath: 'Oil spikes, equities sell off, volatility jumps.', signposts: ['New actors join', 'Emergency stock releases'] },
      ],
      analogues: [{ event: 'Mock analogue', year: '2019', marketReaction: 'Oil +10% for a week, then retraced.', fit: 'Similar supply-risk shock.' }],
      theRoom: [
        { advisor: 'Treasury', view: 'Markets have priced this; no stability concern.' },
        { advisor: 'CEA', view: 'Inflation pass-through is small unless oil holds the gain for a quarter.' },
        { advisor: 'NEC', view: 'Watch shipping-exposed retailers going into the holiday quarter.' },
        { advisor: 'NSC', view: 'I am less sanguine: escalation risk is underpriced.' },
      ],
      watchList: ['Brent front-month', 'Container freight index', 'VIX'],
      whatWouldChangeTheCall: 'A direct hit on production capacity.',
      confidence: 'low',
    },
  };
}
