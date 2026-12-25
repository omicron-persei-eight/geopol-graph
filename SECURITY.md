# Security policy

Geopol Graph handles accounts, sessions and payments, so we take reports seriously.

## Reporting a vulnerability

**Please don't open a public issue.** Report it privately through GitHub instead: go to the repository's **Security** tab and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and the impact as you understand it. You'll get an acknowledgement within a few days. Please give us reasonable time to ship a fix before disclosing it publicly.

## Scope

In scope: this repository's code, including authentication and sessions, workspace isolation, the Stripe webhook, the ingest fetcher (SSRF guard), and handling of AI output in the browser.

Out of scope: third-party services (Stripe, the Claude API, MongoDB Atlas), denial of service through volume alone, and reports from automated scanners without a demonstrated impact.

## Running your own copy

- Never commit `.env`. Use test-mode Stripe keys outside production.
- Before pushing, run `node .claude/skills/secrets-review/scan.mjs --staged`. It flags API keys, private keys, passwords and personal emails, with values redacted.
- The server listens on `127.0.0.1` by default, so a dev copy is not reachable from your network. In production set `HOST=0.0.0.0` (or the interface your proxy uses), `NODE_ENV=production` (secure cookies, HSTS) and `TRUST_PROXY` when behind a load balancer.
- Keep dependencies current: `npm audit --omit=dev`.
