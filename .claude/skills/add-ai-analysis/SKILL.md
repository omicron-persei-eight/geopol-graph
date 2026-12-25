---
name: add-ai-analysis
description: Add or change an AI analysis feature in Geopol Graph (like Ask AI on an edge or the Situation Room market brief) - prompt + JSON schema module, mock output, quota and plan gating, saved briefs, UI rendering and tests. Use when building a new Claude-powered analysis, changing what a brief returns, or editing the analysis prompts.
---

# Adding an AI analysis

Follow the existing pair: `server/ai.js` (edge outcomes) and `server/market.js` (market brief). Every AI feature has the same seven parts.

## 1. Module `server/<feature>.js`
- `SYSTEM` prompt with the rules and `SCHEMA` (a JSON template) in the prompt. Parse with `extractJson(result.text)`. If parsing fails, return `raw` text instead of throwing (the UI shows it).
- Call `requireAI()` first. It throws 503 when AI is off and returns `'mock' | 'anthropic'`.
- Context comes from the model: `model.getStory`, `getLink`, `neighbors`, `ripple`. The model's ripple and links are the product's edge, so feed them in.
- Web search: `tools: useWebSearch ? [webSearchTool({ maxUses: N })] : undefined`, then `collectSources(reported, result)` from `ai.js`. It marks URLs the search actually returned as `verified`. Never trust model-reported URLs unchecked.
- Return `{ key, model, mode, brief|analysis, raw?, sources, generatedAt, ... }`. `key` is `story:<id>` or `edge:<a>|<b>` with `a < b`.
- **Mock branch:** when `mode === 'mock'`, return a canned object of the same shape with `[MOCK]` in the headline. Tests and offline UI work depend on it.

## 2. Content rules (non-negotiable)
- Even-handed: mechanisms, incentives and constraints; no advocacy for any party or government.
- Likelihoods are low/medium/high; frame results as scenarios and likely outcomes, not certainties.
- Without web search: no current prices or levels, and no claims about events after the knowledge cutoff.
- Anything touching markets: no buy/sell/hold/short/hedge calls, no allocations, nothing tailored to an individual. Include `MARKET_DISCLAIMER` (from `market.js`) in the result and show it in the UI. This is a legal line for a paid product.
- Ask for "ONLY a JSON object".

## 3. Quota and plan
- New metered feature: add a key to `limits` for **every** plan in `PLANS` and a label in `FEATURE_LABEL` (`server/billing.js`). Otherwise `consume()` treats the limit as 0 and always returns 402.
- Or reuse `'ai'` if it should share the general allowance.
- Web search is Pro-only: call `requireWebSearch(req, useWebSearch)` in the route.

## 4. Route in `server/app.js`
Validate ids against the model **before** spending quota (e.g. `m.getStory(id)` → 404), then:
```js
const out = await withQuota(db, req.user, '<feature>', () => yourFn(m, args));
await repo.saveBrief(req.ws, '<kind>', out.key, out);
```
`withQuota` refunds the unit if the call throws. Clamp user strings (`.slice(0, 1000)` for questions, `.slice(0, 40)` for horizons).

## 5. Client
- `public/js/api.js`: add the method.
- `public/js/app.js`: a form like `marketFormHtml()`, wiring like `bindMarketForm()`, and a renderer like `marketHtml()`. **Escape every model string with `esc()`.** Model output is untrusted HTML. Cache in `state.briefs` under `briefId(kind, key)` and restore saved results with `loadSaved(kind, key)`. Call `refreshAccount()` after a successful call so usage updates.
- `usageNote('<feature>')` shows "x of y used"; `renderAccount()` keeps it current.
- Styles go at the end of `public/styles.css`. Use **only** the theme tokens (`--text`, `--muted`, `--card`, `--line`, `--accent`, `--up`, `--down`, etc.), never hex values, so the feature works in both the light and dark themes. Check both with the toggle (`[data-theme-toggle]`) before calling it done.

## 6. Tests (`test/api.test.js`, mock mode)
Cover: the shape of a mock response, a usage increment in `/api/me`, saved via `/api/briefs?key=`, 404 for unknown ids with **no** quota spent, 402 when over the Free limit, and 402 for web search on Free.

## 7. Docs
Update `docs/reference.md`: the feature section, the REST API list, and the plan table if limits changed. Update the README too if the feature is worth showing on the front page.

Verify with `npm test`, then in the browser (see the `run-app` skill). Only try a real-key run if the user has a key set and agrees to the cost.
