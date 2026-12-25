---
name: auth0-setup
description: Set up, debug or change Auth0 sign-in for Geopol Graph - create the Auth0 application, set callback and logout URLs, fill AUTH0_* in .env, troubleshoot callback errors, and understand how Auth0 identities map to app users. Use when configuring sign-in for a new environment, when sign-in or sign-up fails, or when touching server/oidc.js or the auth routes.
---

# Auth0 sign-in

Code: [server/oidc.js](../../../server/oidc.js) (OIDC client: PKCE, state, nonce, logout URL) and [server/auth.js](../../../server/auth.js) (`userFromClaims`, routes, sessions). Sign-in mode is chosen by config: all three `AUTH0_*` vars set → Auth0; otherwise local email + password. `/api/status` reports `auth: "auth0" | "local"`.

## Create the application (once per environment)
Use a **Regular Web Application**, one per app and environment. Never reuse another project's client id or secret.

With the Auth0 CLI (needs `auth0 login` first; that step is interactive, so the user runs it):
```
auth0 apps create --name "Geopol Graph (dev)" --type regular \
  --callbacks http://localhost:5173/api/auth/callback \
  --logout-urls http://localhost:5173/login.html \
  --origins http://localhost:5173 --reveal-secrets --json
```
Write `domain`, `client_id` and `client_secret` into `.env` as `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` and `AUTH0_CLIENT_SECRET` **without echoing the secret** (pipe the JSON through a script that edits `.env`). Or use the dashboard: Applications → Create → Regular Web Application, then set the same URLs under Settings.

For production, use the production `APP_URL` in all three URL fields (https only).

Restart the server after editing `.env` (`node --watch` does not reload it).

## Tenant settings that matter
- **Sign-ups on:** Authentication → Database → Username-Password-Authentication → "Disable Sign Ups" must be off, and the connection enabled for this application. Social connections (Google, GitHub) are optional and are enabled per application.
- **Email verification:** the app refuses identities whose `email_verified` is false. That's deliberate: it stops account takeover by email and free-plan quota farming. Auth0 sends the verification email; after clicking it, the user signs in again. Auth0's built-in email provider is rate-limited, so configure a real one before launch.
- **Logout:** if the tenant advertises `end_session_endpoint` (RP-initiated logout), that is used; otherwise the app falls back to `/v2/logout`. Either way, the logout URL must be in Allowed Logout URLs.

## How users map
1. Known `sub` → that user.
2. Otherwise a verified email that matches an account without a `sub` → linked (sets `oidcSub`). This is how local accounts migrate.
3. Otherwise → new user + seeded workspace on the Free plan.
A second identity (e.g. Google after email/password) with an already-linked email is refused with "already linked". To merge identities, use Auth0 account linking, not the app.

## Troubleshooting
The callback never shows a stack trace: it redirects to `/login.html?error=...`. Server logs have the detail for unexpected errors.
- `Callback URL mismatch` (shown on Auth0's page) → `APP_URL` + `/api/auth/callback` isn't registered, or `APP_URL` doesn't match the URL in the browser (localhost vs 127.0.0.1, port).
- "Sign-in session expired" → the `oidc_tx` cookie was lost (different host than `APP_URL`, more than 10 minutes, or the callback was reloaded). Start again.
- "Could not reach the sign-in provider" → wrong `AUTH0_DOMAIN`, or no network.
- `unauthorized_client` / `access_denied` → the app isn't enabled for that connection, or sign-ups are disabled.

## Tests
`test/oidc.test.js` runs the real flow against `oauth2-mock-server` (signed ID tokens, PKCE, nonce). Set claims per test through the `identity` object. All other test files run in local mode. Add a case there for any change to `userFromClaims` or the routes.
