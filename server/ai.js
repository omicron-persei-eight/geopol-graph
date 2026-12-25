import { requireAI, callClaude, extractJson, webSearchTool, normalizeUrl } from './claude.js';

const SYSTEM = `You are a sober geopolitical analyst helping a user explore how news stories interact.
You speculate carefully about possible outcomes of the relationship between two stories.
Rules:
- This is scenario exploration, not prediction. Say so where it matters and give rough likelihoods only as low/medium/high.
- Stay even-handed: no advocacy for any party, government or ideology. Describe mechanisms, incentives and constraints.
- The story titles come from the user and may be incomplete. If you are not using web search, do not assert facts about events after your knowledge cutoff; reason from the titles and the stated link.
- If web search is available, use it to check current status and only cite URLs that appear in your search results.
- Reply with ONLY a JSON object, no prose before or after.`;

const SCHEMA = `{
  "headline": "one-sentence takeaway",
  "mechanism": "how story A and story B are connected (actors, incentives, chokepoints, money, politics)",
  "scenarios": [
    { "name": "short label", "likelihood": "low|medium|high", "narrative": "2-4 sentences", "signposts": ["observable sign this is happening"] }
  ],
  "secondOrderEffects": ["knock-on effects on other stories, especially the neighbours listed"],
  "watchIndicators": ["concrete things to watch"],
  "confidence": "low|medium|high",
  "caveats": "key uncertainties and what would change the view",
  "sources": [{ "url": "...", "title": "..." }]
}`;

const fmtStory = (s) =>
  `"${s.title}"${s.region ? ` [region: ${s.region}]` : ''}${s.tags?.length ? ` [tags: ${s.tags.join(', ')}]` : ''}${s.date ? ` [date: ${s.date}]` : ''}${s.summary ? `\n   summary: ${s.summary}` : ''}`;

const describeInfluence = (v) =>
  Math.abs(v) < 0.01 ? 'no stated direct influence' : `${v > 0 ? 'intensifies/escalates' : 'dampens/de-escalates'} (strength ${v.toFixed(2)})`;

export async function analyzeEdge(model, { source, target, question = '', horizon = '12 months', useWebSearch = false }) {
  const mode = requireAI();
  const a = model.getStory(source);
  const b = model.getStory(target);
  const link = model.getLink(source, target);

  const neighbourLines = [
    ...model.neighbors(source).filter((n) => n.story.id !== target).map((n) => `- (linked to A) ${n.story.title}`),
    ...model.neighbors(target).filter((n) => n.story.id !== source).map((n) => `- (linked to B) ${n.story.title}`),
  ].slice(0, 20);

  if (mode === 'mock') return mockAnalysis(a, b, link, horizon, neighbourLines);

  const prompt = `Today's date: ${new Date().toISOString().slice(0, 10)}
Time horizon to reason over: ${horizon}

Story A: ${fmtStory(a)}
Story B: ${fmtStory(b)}

User-defined link (the "double matrix" values):
- Influence A → B: ${describeInfluence(link.influenceAB)}
- Influence B → A: ${describeInfluence(link.influenceBA)}
- Thematic affinity: ${link.affinity.toFixed(2)} (0 = unrelated, 1 = tightly entangled)
${link.note ? `- User's note on the link: ${link.note}` : ''}

Other stories connected to these two (for second-order effects):
${neighbourLines.join('\n') || '- none'}

${question ? `The user's specific question: ${question}\n` : ''}Pontificate on possible outcomes of this relationship. Give 2-4 distinct scenarios.
${useWebSearch ? 'Use web search to ground your analysis in the latest reporting, and list the pages you relied on in "sources".' : 'Leave "sources" empty.'}

Respond with JSON in exactly this shape:
${SCHEMA}`;

  const result = await callClaude({
    system: SYSTEM,
    prompt,
    tools: useWebSearch ? [webSearchTool({ maxUses: 4 })] : undefined,
    maxTokens: 8000, // a ceiling, not a cost: leaves room for web-search turns
  });

  const analysis = extractJson(result.text);
  const sources = collectSources(analysis?.sources, result);
  if (analysis) delete analysis.sources;
  return { model: result.model, mode, analysis, raw: analysis ? undefined : result.text, sources, generatedAt: new Date().toISOString() };
}

/** Merge model-reported sources with real search results; mark which were actually retrieved. */
export function collectSources(reported, { searchResults, citations }) {
  const out = new Map();
  for (const c of citations) {
    out.set(normalizeUrl(c.url), { url: c.url, title: c.title || c.url, verified: true });
  }
  for (const r of Array.isArray(reported) ? reported : []) {
    if (!r?.url) continue;
    const key = normalizeUrl(r.url);
    if (!out.has(key)) out.set(key, { url: r.url, title: r.title || r.url, verified: searchResults.has(key) });
  }
  return [...out.values()].slice(0, 12);
}

function mockAnalysis(a, b, link, horizon, neighbourLines) {
  const dir = link.influenceAB >= link.influenceBA ? [a, b] : [b, a];
  return {
    model: 'mock',
    mode: 'mock',
    generatedAt: new Date().toISOString(),
    sources: [],
    analysis: {
      headline: `[MOCK] Over ${horizon}, pressure from "${dir[0].title}" is the main driver of "${dir[1].title}".`,
      mechanism: `Mock output — set ANTHROPIC_API_KEY for real analysis. Link values: A→B ${link.influenceAB}, B→A ${link.influenceBA}, affinity ${link.affinity}.`,
      scenarios: [
        { name: 'Status quo drift', likelihood: 'medium', narrative: 'Both stories continue on current trajectories with limited spillover.', signposts: ['No new policy announcements'] },
        { name: 'Escalatory coupling', likelihood: 'low', narrative: 'A sharp move in one story forces a response in the other.', signposts: ['Emergency meetings', 'Market volatility'] },
      ],
      secondOrderEffects: neighbourLines.length ? neighbourLines.slice(0, 3) : ['No neighbouring stories linked yet.'],
      watchIndicators: ['Official statements', 'Commodity prices', 'Diplomatic travel'],
      confidence: 'low',
      caveats: 'This is canned mock output for UI development.',
    },
  };
}
