---
name: run-app
description: Start Geopol Graph locally (MongoDB in Docker + Node server), sign in, and smoke-test it, with or without a real Claude API key. Use when asked to run, start, demo, screenshot or manually verify the app, or when a change needs checking in the real app rather than only in tests.
---

# Run Geopol Graph locally

## 1. Database
```
docker compose up -d                  # mongo:8 on 127.0.0.1:27017, data in the mongo-data volume
docker compose ps                     # STATUS should be "Up"
```
If `docker` errors with `dockerDesktopLinuxEngine ... cannot find the file`, Docker Desktop isn't running. Ask the user to start it. Don't try to install `mongod`.

## 2. Environment
`.env` needs at least `MONGODB_URI=mongodb://localhost:27017/geopol`. See `.env.example` for the rest.
- No `ANTHROPIC_API_KEY`? Run with `AI_PROVIDER=mock` for canned AI output (no cost, deterministic).
- Billing is off unless all three `STRIPE_*` vars are set. Everyone is on Free then, and the Upgrade button is hidden.
- Never print `.env` values. List names only: `grep -oE "^[A-Z_]+=" .env`.

## 3. Start
```
npm run dev                                        # http://localhost:5173, restarts on file changes
PORT=5199 AI_PROVIDER=mock node server/index.js    # spare port + mock AI, for automated checks
```
Start it in the background. The ready line is `Geopol Graph running at ... (AI: <mode>, billing: <stripe|off>)`. dotenv does not override variables already set in the shell, so inline `PORT=` / `AI_PROVIDER=` win.

The server listens on `127.0.0.1` by default, so it is reachable only from this machine. To open it from a phone or another computer on the network, start it with `HOST=0.0.0.0` and browse to the machine's LAN IP. That address also needs to be in `APP_URL` for Stripe and Auth0 redirects, and the startup log warns that the server is exposed.

## 4. Sign in
If `AUTH0_*` is set in `.env`, sign-in goes through Auth0 (see the `auth0-setup` skill) and can't be scripted against the real tenant. For automated checks, start a second server with those vars blanked: `AUTH0_DOMAIN= AUTH0_CLIENT_ID= AUTH0_CLIENT_SECRET= PORT=5199 AI_PROVIDER=mock node server/index.js`, which uses local accounts.

Every `/api` route except `/api/status`, `/api/auth/*` and the webhook needs a session, and `/` redirects to `/login.html` without one. Create a fresh account per check (`check<timestamp>@example.com`, a password of 10+ characters). New accounts get the 12-story sample map from `data/seed.json`.

Give a test account Pro without Stripe (unlocks web search and higher quotas):
```
docker exec geopol-graph-mongo-1 mongosh geopol --quiet --eval 'db.users.updateOne({email:"x@example.com"},{$set:{planOverride:"pro"}})'
```

## 5. Smoke test with curl
```
B=http://localhost:5199; J=$(mktemp)
curl -s -c $J -b $J -H 'content-type: application/json' -d '{"email":"smoke1@example.com","password":"correct horse battery"}' $B/api/auth/signup
curl -s -b $J $B/api/me
curl -s -b $J -H 'content-type: application/json' -d '{"storyId":"redsea"}' $B/api/market-brief | head -c 300
```

## 6. Check the UI in a browser
No browser tool? Drive the local Chrome with `puppeteer-core`, installed in the scratchpad, not in the repo:
`executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'`. Sign up through `/login.html`, click `#storyList li[data-id="redsea"]`, click `#mktBtn`, wait for `.mkt`, then screenshot. Expect 401s in the console from the pre-login checks; those are normal.

## 7. Clean up
Stop the background server when done. Leave the Docker container running unless the user asks; it holds their local data.
