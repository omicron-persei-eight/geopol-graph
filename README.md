<h1 align="center">Geopol Graph</h1>

<p align="center"><b>See how world events connect, and what they could mean for markets.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-4f5bd5"></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-2f9e5b">
  <img alt="MongoDB" src="https://img.shields.io/badge/database-MongoDB-2f9e5b">
  <img alt="No build step" src="https://img.shields.io/badge/build%20step-none-8a919c">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/graph-dark.png">
  <img alt="The story map with a rare earth export story selected: its links and downstream stories are highlighted, and its sources are listed on the right" src="docs/images/graph-light.png">
</picture>

A tariff hits chip supply, chip supply raises the stakes in the Taiwan Strait, and a shipping attack moves gas prices in Europe. Geopol Graph puts those stories on one map, scores how hard each one pushes on the others, and uses Claude to work through what could happen next.

- **Pull in the news.** Search a topic, read RSS feeds or paste an article. You get distinct stories with sources, not a pile of headlines.
- **See the knock-on effects.** Select a story and watch its push travel through the map, several steps out.
- **Get a briefing.** Ask what it could mean for equities, rates, currencies and commodities, and hear where the advisers disagree.

## What it does

### Brief me like the Situation Room

Pick a story and click **Brief me**. You get the bottom line first, then a view from each adviser role (Treasury, CEA, NEC and NSC), dissent included, and the likely impact on each asset with its direction, size and likelihood. Scenarios, historical parallels, a watch list and sources follow.

![Market brief on Red Sea shipping: bottom line up front, four adviser views, and likely impacts on Brent crude, freight rates and shipping equities](docs/images/market-brief.png)

### Turn news into a map, with you in charge

<table>
<tr>
<td width="36%" valign="top"><img alt="An ingested story in the review inbox, with verified sources and proposed links to existing stories" src="docs/images/ingest.png"></td>
<td valign="top">

Claude finds the stories, attaches the sources and proposes how each one links to your map. **Nothing is added until you accept it.**

- **Checked sources:** ✓ means the link was really retrieved, ⚠ means check it yourself.
- **Proposed links:** each has a strength in both directions and a reason. Untick any you disagree with.
- **Duplicates spotted:** merge new sources into a story you already track.

Three ways in: AI web search, RSS feeds, or a single article URL.

</td>
</tr>
</table>

### Ask what happens next

Click the link between two stories and choose **Ask AI**. You get two to four scenarios, how likely each one is, and the signs that would tell you it's under way.

![Two scenarios for the link between Taiwan Strait activity and chip supply, each with a likelihood and signposts to watch](docs/images/ask-ai.png)

### Check the reasoning

Every connection is a number you can see and change. One matrix holds **influence** (who pushes whom, from −1 dampens to +1 intensifies). The other holds **affinity** (how entangled two stories are). The ripple effect is computed from the influence matrix and goes into the market brief, so your view of the world shapes the analysis.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/matrix-dark.png">
  <img alt="Heatmap of the influence matrix across 14 stories" src="docs/images/matrix-light.png" width="760">
</picture>

## How it works

```mermaid
flowchart LR
  A[Web search, RSS<br/>or article URL] --> B[Review inbox]
  B -->|you accept| C[(Story map:<br/>influence + affinity)]
  C --> D[Ripple effect]
  C --> E[Ask AI:<br/>scenarios]
  D --> F[Market brief]
  C --> F
```

## Quick start

You need Node 20+ and Docker (or any MongoDB).

```bash
git clone https://github.com/omicron-persei-eight/geopol-graph.git
cd geopol-graph
npm install
docker compose up -d      # MongoDB on 127.0.0.1:27017
cp .env.example .env      # then set MONGODB_URI and ANTHROPIC_API_KEY
npm run dev               # http://localhost:5173
```

Create an account and you start with a 12-story sample map. No API key? Set `AI_PROVIDER=mock` to try the interface with canned answers. AI calls are billed to your own Anthropic account.

Run the tests with `npm test`. They use a temporary database, so Docker isn't needed.

## Also included

- **Accounts:** built-in email and password, or Auth0. Every account has its own private map.
- **Plans and billing:** Free and Pro limits with Stripe Checkout, if you want to run it as a service. Without Stripe, everyone is on Free.
- **Light and dark themes.**
- **Backtesting:** write a brief as of a past date and score it against what markets did.
- **Claude Code skills** in [.claude/skills](.claude/skills) for running, testing and extending the app.

The [reference](docs/reference.md) covers the model, API, storage, billing and code layout.

## What it isn't

- **Not investment advice.** Briefs describe likely market outcomes. They never say buy, sell or hold, and they aren't tailored to anyone.
- **Not a proven forecaster.** Backtesting so far is one small case with too few scorable calls to show any accuracy. Treat the output as structured thinking, not prediction.
- **Not a live data feed.** Prices in a brief come from web search results, or are left out when search is off.

- **Sample data:** the seed stories are illustrative sample data, not a statement of current events.
- **Speculative by design:** AI output is labelled as speculative scenarios. The prompts ask for neutral, mechanism-focused analysis with no advocacy.
- **Publisher terms:** RSS feeds are read through their public feeds. Respect each publisher's terms if you add more sources.

The screenshots show real AI output from December 25, 2026 on a demo account.

## Configuration (`.env`)

| Var | Default | |
|---|---|---|
| `MONGODB_URI` | — | required. Local: `mongodb://localhost:27017/geopol` |
| `APP_URL` | `http://localhost:$PORT` | public URL, used for Stripe and Auth0 redirects |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | — | all three switch sign-in to Auth0 (Regular Web Application). `AUTH0_ISSUER_BASE_URL` can replace the domain for another OIDC provider |
| `SOURCE_URL` | — | link to this code (or your fork), shown as **Source** in the UI. Required by the AGPL when you host it for others |
| `ANTHROPIC_API_KEY` | — | needed for Ask AI, market briefs and AI ingest |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | any Messages API model |
| `ANTHROPIC_WEB_SEARCH_TOOL` | `web_search_20250305` | newer versions such as `web_search_20260209` add dynamic filtering |
| `NEWS_ALLOWED_DOMAINS` | — | comma-separated allow-list for web search |
| `AI_PROVIDER` | — | `mock` returns canned AI output, for offline UI work |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO` | — | all three turn billing on. Without them everyone stays on Free |
| `NODE_ENV` | — | `production`: secure cookies, HSTS, generic 500 messages |
| `TRUST_PROXY` | — | set to `1` behind a load balancer, so rate limits see client IPs |
| `AUTH_RATE_LIMIT` | `20` | sign-in / sign-up attempts per IP per 15 minutes |
| `PORT` | `5173` | |
| `HOST` | `127.0.0.1` | interface to listen on. The default keeps a dev server off the local network. Set `0.0.0.0` in a container or behind a reverse proxy |

Web search is billed per search on top of tokens. See the [web search tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool).

## Before running it as a paid service

These are not built yet:
- **Email:** with Auth0, verification and password reset are handled by Auth0 (set up a custom email provider in Auth0 for production volumes). In local mode they are not built.
- **Legal:** Terms of Service, Privacy Policy, and a securities-lawyer review of the market brief. The output is impersonal and disclaimed, but the rules on paid market commentary vary by country.
- **Pricing:** set `PLANS` from measured cost per brief (tokens + searches) and your price.
- **Market data:** live prices need a licensed data feed. Redistribution licences cost money and come with display rules.
- **Ops:** hosting (any Node host + MongoDB Atlas), backups, error tracking and an admin view. When deploying, set `HOST=0.0.0.0` (the default `127.0.0.1` is local-only), `NODE_ENV=production` and `TRUST_PROXY`.

## License

[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). You can use, modify and self-host it. If you run a modified version as a service for others, you must offer those users your source code: set `SOURCE_URL` to your fork, and the app links to it.

Security issues: see [SECURITY.md](SECURITY.md).
