# Geopol Graph reference

How each part works, the API and the code layout. For an overview and setup, start with the [README](../README.md).

## The double-matrix model

`src/model/DualMatrix.js` (isomorphic, used by the server and importable in the browser at `/model/DualMatrix.js`)

| Matrix | Shape | Range | Meaning |
|---|---|---|---|
| `influence[i][j]` | directed | −1 … +1 | how story *i* pushes on story *j*. **+** intensifies / escalates, **−** dampens / de-escalates |
| `affinity[i][j]` | symmetric | 0 … 1 | thematic entanglement (shared actors, region, resources), with no claim of causality |

Two stories are connected when any of `influence[i][j]`, `influence[j][i]` or `affinity[i][j]` is non-zero. Adding a story grows both matrices by a row and a column. Deleting one splices them out.

Derived analysis:
- **Ripple effect:** `Σₖ decayᵏ⁻¹ · (eᵢ · Aᵏ)` over the influence matrix. Signs compose across hops, so a dampener of an escalator comes out as a net dampener.
- **Centrality:** weighted degree across both matrices. It sets the node size.
- **Suggestions:** tag Jaccard overlap plus a same-region bonus for unlinked pairs.

## Market brief (Situation Room)

Select a story (or an edge, then the **Markets** tab) and click **Brief me**. The server sends Claude the story or pair, its connections and the **ripple effect from the influence matrix**, so the model's second-order view feeds the briefing. The answer is written as the principal's briefing team (Treasury, CEA, NEC, NSC) and comes back as structured JSON:

- bottom line up front and market regime (risk-off, risk-on, mixed, contained)
- likely impacts by asset (direction, magnitude band, low/medium/high likelihood, horizon, rationale)
- tailwinds and headwinds by sector or company, transmission channels, 2–3 scenarios with signposts
- historical analogues and what markets did then
- **The room:** one view per adviser, including dissent
- watch list, what would change the call, confidence, and sources (verified against real search results when web search is on)

**Backtesting:** pass `asOf: "YYYY-MM-DD"` to write the brief as if on that date (web search is refused in this mode, since results would include later news). `npm run backtest -- backtests/<case>.json` runs a saved case and scores each predicted move against realized prices. Cases and results live in a local, gitignored `backtests/` folder. See the `backtest` skill for the case format and the method that keeps hindsight out.

Scope is deliberately impersonal: likely outcomes for markets only. The prompt forbids buy/sell/hold calls, allocations and anything tailored to an individual, and every brief carries a not-investment-advice disclaimer. Without web search the model reasons about direction and does not quote current prices; there is no live market-data feed yet.

## Ask AI on an edge

Click an edge, then **Ask AI**. The server sends both stories, the link values and note, neighbouring stories (for second-order effects), your optional question and a time horizon. It gets back structured JSON: headline, mechanism, 2–4 scenarios with low/medium/high likelihood and signposts, second-order effects, indicators to watch, confidence and caveats. Tick **Ground with web search** (Pro) to have Claude check current reporting and return sources.

## Ingest (news → review inbox → map)

Ingested stories never go straight into the matrix. They land in the **Review inbox**, where you can edit the title, tick which proposed links to apply, then **Accept**, **Merge refs into existing**, or **Reject**.

| Mode | What it does | References |
|---|---|---|
| **AI web search** (Pro) | Claude runs the web search server tool on your topic and returns distinct stories, each with 1–4 sources. | Each URL is checked against the URLs the search actually returned. A match gets ✓; an unconfirmed URL gets ⚠. |
| **RSS feeds** | Reads the feeds in `data/feeds.json` (RSS 2.0, Atom and RDF). With AI on, Claude groups the headlines into stories. With AI off, each headline becomes its own candidate. | The feed articles themselves (✓). |
| **Article URL** | Fetches one page, strips it to text, and has Claude extract the story. | That URL (✓). |

With AI on, every mode also returns:
- `duplicateOf`: when the candidate matches an existing story, so you can merge references instead of adding a duplicate
- `proposedLinks`: influence and affinity values toward existing stories, each with a rationale (saved as the link note)

Safety: URL and feed fetching refuses localhost and private or link-local IPs (an SSRF guard), times out after 12 s and caps pages at 2 MB. Users can only pick from the server's feed list; they cannot submit their own feed URLs. You can restrict web search to trusted outlets with `NEWS_ALLOWED_DOMAINS`.

## Accounts, plans and billing

- **Auth:** two modes, picked by configuration.
  - **Auth0** (when `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` and `AUTH0_CLIENT_SECRET` are set): users sign up and sign in through Auth0's Universal Login, so passwords, social logins, MFA and email verification are Auth0's job. The server runs the OIDC authorization-code flow with PKCE, state and nonce ([server/oidc.js](../server/oidc.js)), then issues its own session. Accounts are matched by Auth0 `sub`; a **verified** email links to an existing account with that email, and unverified emails are refused. Password routes are switched off in this mode.
  - **Local** (no Auth0 config): email and password, hashed with scrypt. Meant for self-hosting, development and tests.
  - Either way: httpOnly `SameSite=Lax` session cookie (`Secure` in production), only its hash stored, rate-limited sign-in, and a same-origin check on every write.
- **Tenancy:** every API route is scoped to the signed-in user's workspace. New accounts get the sample map.
- **Plans** (`server/billing.js` → `PLANS`; the numbers are placeholders):

  | | Free | Pro |
  |---|---|---|
  | Stories | 40 | 2,000 |
  | AI analyses (Ask AI, AI ingest) / month | 20 | 500 |
  | Market briefs / month | 3 | 150 |
  | Web search grounding and AI web search ingest | — | ✓ |

  Quotas are taken atomically before an AI call and refunded if the call fails. Over-limit requests return **402** and the UI offers an upgrade.
- **Stripe:** **Upgrade** opens Stripe Checkout for `STRIPE_PRICE_PRO`; **Billing** opens the Stripe Customer Portal (card, invoices, cancel). The webhook at `/api/billing/webhook` verifies the signature, ignores duplicate and out-of-order events, and sets the plan from `customer.subscription.*`. `past_due` keeps Pro while Stripe retries the card. To give someone Pro by hand, set `planOverride: "pro"` on their user document.

Local Stripe testing:
```
stripe listen --forward-to localhost:5173/api/billing/webhook   # prints the whsec_... for STRIPE_WEBHOOK_SECRET
```
Then upgrade in the app with test card `4242 4242 4242 4242`. In the Stripe dashboard, enable the Customer Portal and subscribe the webhook endpoint to `checkout.session.completed` and `customer.subscription.created/updated/deleted/paused/resumed`.

## Storage (MongoDB)

The matrices are never stored dense. Each workspace keeps one document per story and one per **linked pair** (`toLinks()` / `DualMatrix.fromSparse()`), so storage grows with links, not N². A request loads the workspace's stories and links, rebuilds the matrices in memory, applies the change through the model (which owns validation), and writes back only the documents that changed. Nothing is cached in-process, so you can run several app instances.

| Collection | Holds |
|---|---|
| `users` | email, scrypt password hash, workspace, Stripe customer and subscription state |
| `sessions` | SHA-256 of the session token (TTL index), so a DB leak doesn't leak live sessions |
| `workspaces` | one per account today; the `workspaceId` on every graph document is what makes teams possible later |
| `stories`, `links` | the graph. Links are canonical (`a < b`), so `influenceAB` always means a → b |
| `inbox` | ingest candidates awaiting review (capped at 300 per workspace) |
| `briefs` | every Ask AI and market brief result, so paid analyses aren't lost on reload |
| `usage` | per-user monthly counters for quotas |
| `stripeEvents` | webhook event ids, for idempotency (30-day TTL) |

To import an old `data/db.json` into an account: `npm run import:json -- --email you@example.com --file data/db.json`.

## REST API

All routes except `/api/status`, `/api/auth/*` and the webhook need a session cookie (401 otherwise). 402 means a plan limit.

```
GET    /api/status                      AI mode, model, billing on/off, feeds
GET    /api/auth/login[?signup=1]       Auth0 mode: redirect to Universal Login (sign-up screen with signup=1)
GET    /api/auth/callback               Auth0 mode: provider returns here
POST   /api/auth/signup                 local mode: {email, password}
POST   /api/auth/login                  local mode: {email, password}
POST   /api/auth/logout                 → {redirect?} (Auth0 logout URL in Auth0 mode)
GET    /api/me                          user, plan, subscription, usage this month
POST   /api/billing/checkout            → {url}  Stripe Checkout
POST   /api/billing/portal              → {url}  Stripe Customer Portal
POST   /api/billing/webhook             Stripe only (signed)

GET    /api/graph                       stories, edges, centrality, matrices, inboxCount
POST   /api/stories                     {title, region?, tags?, date?, summary?, references?}
PUT    /api/stories/:id                 partial update
DELETE /api/stories/:id
PUT    /api/links                       {source, target, influenceAB?, influenceBA?, affinity?, note?}
DELETE /api/links?source=&target=
GET    /api/ripple/:id?hops=3&decay=0.6
GET    /api/suggestions?min=0.2
POST   /api/ask                         {source, target, question?, horizon?, useWebSearch?}
POST   /api/market-brief                {storyId | source+target, question?, horizon?, useWebSearch?, asOf?}
GET    /api/briefs?key=story:<id>|edge:<a>|<b>   saved analyses, newest first
POST   /api/ingest                      {mode: search|feeds|url, query?, url?, feeds?, limit?}  → 201 {added, inbox}; 200 {added: 0, note} if no feed headline matches the topic (no AI credit spent)
GET    /api/inbox
POST   /api/inbox/:id/accept            {edits?, linkIndexes?, mergeInto?}
DELETE /api/inbox/:id                   reject one
DELETE /api/inbox                       clear
```

## Project layout

```
server/
  index.js        entry: connect to MongoDB, start the app
  app.js          createApp({db}): middleware, routes, plan gating
  db.js           MongoDB connection, collections, indexes
  graphRepo.js    per-workspace graph persistence (sparse links ↔ DualMatrix), inbox, saved briefs
  auth.js         sessions, account creation/linking, sign-in routes (Auth0 or local), requireUser
  oidc.js         OpenID Connect client for Auth0 (PKCE, state, nonce, logout URL)
  billing.js      plans, quotas, Stripe Checkout / Portal / webhook
  claude.js       Messages API client: web search tool, pause_turn handling, JSON extraction
  ai.js           edge scenario analysis
  market.js       Situation Room market brief (asOf = backtest mode)
  backtest.js     scoring of predicted vs realized market moves
  ingest.js       search / feeds / url ingest, feed parser, URL verification, SSRF guard
src/model/
  DualMatrix.js   the double-matrix model (+ sparse import/export)
public/
  index.html, login.html, styles.css   (theme tokens: dark + light)
  js/theme.js     applies the saved or OS theme before first paint; [data-theme-toggle] switches it
  js/app.js       UI controller (graph, inspector, account bar, market brief)
  js/login.js     sign-in / create account
  js/graph.js     D3 force graph
  js/matrixView.js  heatmaps of both matrices
  js/api.js       fetch wrapper (401 → sign-in page)
data/
  seed.json       sample stories for new workspaces (regenerate: npm run seed)
  feeds.json      RSS feeds for ingest
scripts/
  build-seed.js, import-json.js, backtest.js
backtests/        local only (gitignored): backtest cases (stories as of a past date + realized moves); results/ holds runs
.claude/skills/   project skills for Claude Code: run-app, auth0-setup, stripe-testing, add-ai-analysis, data-ops, backtest, secrets-review
docs/             this reference and the README images
docker-compose.yml  local MongoDB
test/             node:test suites (model, ingest parsing, API + auth + quotas, OIDC flow against a mock provider, Stripe webhooks, backtest scoring)
```
