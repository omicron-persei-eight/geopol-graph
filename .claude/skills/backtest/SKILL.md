---
name: backtest
description: Backtest Geopol Graph's market brief on past news - build a case from reporting dated on or before an as-of date, run the brief in as-of mode, and score its predicted market moves against what actually happened. Use when asked whether the app "actually delivers", to check prediction quality, to compare models or prompt changes, or to build a track record.
---

# Backtesting the market brief

Tooling: `server/backtest.js` (scoring), `scripts/backtest.js` (runner), case files in `backtests/*.json`, results in `backtests/results/`. The whole `backtests/` folder is gitignored: cases and results are local research data, so create the folder yourself and never commit them. A case file is `{ name, asOf, horizon, method, confounders, stories, links, briefs: [{ storyId } | { source, target }, plus an optional question], actuals: [{ asset, match, exclude?, from, to, changePct | changeBp, flatWithin, unit, source }] }`. `match` and `exclude` are case-insensitive regexes over the predicted asset name.

## The one rule: no hindsight leaks
A backtest is worthless if later information reaches the model. So:
1. **Pick the as-of date T and the stories first**, from reporting dated ≤ T. Don't pick stories because you know how markets moved afterwards.
2. **Write the summaries only from sources dated ≤ T.** Web searches return later articles too. Check every date, and drop anything after T even if it's relevant. Note any slip in the case's `method`.
3. **Freeze the stories before looking up outcomes.** Only then search for prices at T and T + horizon.
4. Run with `asOf: T` and **no web search**. The API refuses `asOf` + `useWebSearch`, because search results would include later news.
5. The model's training cutoff must be before T. Otherwise it may "remember" the outcome. Pick T after the model's cutoff, and say so in the report.

## Building a case
- T is a trading day. Avoid holidays; use the prior session close as the start.
- Horizon of 2 weeks to 3 months; outcomes run from the close at T to the close at T + horizon.
- 1–3 stories, each with `references` (URL, publisher, `publishedAt` ≤ T). Links are optional.
- `actuals`: one entry per asset you can price, with `from`, `to` and `changePct` (or `changeBp` for yields), a `flatWithin` band (roughly: equities 0.5%, oil 1.5%, gold 1%, dollar index 0.3%, yields 5 bp), a `match` regex for the asset names the model uses, an `exclude` regex (so "S&P 500 energy sector" isn't scored as the S&P 500), and a `source`. When sources conflict, use the midpoint and say so in `source`.
- `confounders`: anything big in the window that isn't the story (central bank decisions, data prints, other shocks). These decide how much a miss means.

## Running
```
AI_PROVIDER=mock npm run backtest -- backtests/<case>.json    # plumbing check, nothing saved
npm run backtest -- backtests/<case>.json                     # real run: ANTHROPIC_API_KEY, a few cents per brief
```
It prints each brief's bottom line, a predicted-vs-actual table, the direction hit rate and a confidence-weighted hit rate (a wrong "high" costs 3× a wrong "low"), then saves the full responses to `backtests/results/`. Real runs spend the user's API credit: confirm first if the user hasn't already asked for the run.

A "credit balance is too low" error means the Anthropic account needs topping up. It isn't a code problem.

## Reading results honestly
- A handful of calls is an anecdote, not a track record. Report n, and don't headline a percentage on n < 20.
- Scoring checks **direction only**. Magnitude and timing aren't scored, and "volatile" calls aren't scored at all.
- Separate misses caused by confounders (e.g. a Fed move) from misses in the geopolitical reasoning. Read the brief's mechanism and scenarios, not just the table.
- Also note what the brief got right that isn't scored: transmission channels, signposts that actually appeared, and dissent in "the room" that turned out correct.
- Keep failed and successful runs both. Never edit a result file or re-run until the numbers look good.
