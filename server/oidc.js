import * as client from 'openid-client';
import { randomBytes, createHash } from 'node:crypto';
import { ModelError } from '../src/model/DualMatrix.js';

/**
 * Sign-in through an OpenID Connect provider: Auth0 by default.
 *
 * Authorization code flow with PKCE, state and nonce, run on the server. The provider proves who
 * the user is; after the callback the app issues its own session cookie (see auth.js), so billing,
 * quotas and workspaces work the same as with local accounts.
 *
 * Config (all three required to turn it on):
 *   AUTH0_DOMAIN           your-tenant.us.auth0.com   (or AUTH0_ISSUER_BASE_URL with a full issuer URL)
 *   AUTH0_CLIENT_ID        the Regular Web Application's client id
 *   AUTH0_CLIENT_SECRET    its client secret
 * The callback URL to register with the provider is  APP_URL + /api/auth/callback
 */

export const TX_COOKIE = 'oidc_tx';
const TX_TTL_MS = 10 * 60 * 1000;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function oidcSettings() {
  const domain = (process.env.AUTH0_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const issuer = (process.env.AUTH0_ISSUER_BASE_URL || '').trim() || (domain ? `https://${domain}/` : '');
  const clientId = (process.env.AUTH0_CLIENT_ID || '').trim();
  const clientSecret = (process.env.AUTH0_CLIENT_SECRET || '').trim();
  const appUrl = (process.env.APP_URL || `http://localhost:${process.env.PORT || 5173}`).replace(/\/$/, '');
  return { issuer, clientId, clientSecret, appUrl, enabled: Boolean(issuer && clientId && clientSecret) };
}

export const oidcEnabled = () => oidcSettings().enabled;

export function createOidc(db) {
  if (!oidcEnabled()) return null;
  let configPromise;

  /** Provider metadata and keys, fetched once (and again after a failure). */
  function config() {
    const { issuer, clientId, clientSecret } = oidcSettings();
    if (!configPromise) {
      const insecure = issuer.startsWith('http://');
      if (insecure && process.env.NODE_ENV === 'production') throw new Error('The OIDC issuer must use https in production');
      configPromise = client
        .discovery(new URL(issuer), clientId, clientSecret, undefined, insecure ? { execute: [client.allowInsecureRequests] } : undefined)
        .catch((err) => {
          configPromise = undefined;
          throw new ModelError(`Could not reach the sign-in provider: ${err.message}`, 502);
        });
    }
    return configPromise;
  }

  const redirectUri = () => `${oidcSettings().appUrl}/api/auth/callback`;
  const cookieOpts = () => ({
    httpOnly: true,
    sameSite: 'lax', // sent on the provider's top-level redirect back to us
    secure: process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true',
    path: '/api/auth',
  });

  return {
    /** Redirects the browser to the provider. signup=true opens the provider's sign-up screen. */
    async start(req, res, { signup = false } = {}) {
      const cfg = await config();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const txId = randomBytes(24).toString('base64url');
      // the transaction lives server-side; the browser only holds an opaque id
      await db.authFlows.insertOne({ _id: sha256(txId), verifier, state, nonce, expiresAt: new Date(Date.now() + TX_TTL_MS) });
      res.cookie(TX_COOKIE, txId, { ...cookieOpts(), maxAge: TX_TTL_MS });
      const params = {
        redirect_uri: redirectUri(),
        scope: 'openid profile email',
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      };
      if (signup) params.screen_hint = 'signup'; // Auth0 Universal Login opens on "Sign up"
      res.redirect(client.buildAuthorizationUrl(cfg, params).href);
    },

    /** Completes the flow; returns the ID token claims ({ sub, email, email_verified, ... }). */
    async finish(req, res, txId) {
      res.clearCookie(TX_COOKIE, cookieOpts());
      if (!txId) throw new ModelError('Sign-in session expired. Try again.', 400);
      const tx = await db.authFlows.findOneAndDelete({ _id: sha256(txId), expiresAt: { $gt: new Date() } });
      if (!tx) throw new ModelError('Sign-in session expired. Try again.', 400);
      const cfg = await config();
      const currentUrl = new URL(req.originalUrl, oidcSettings().appUrl);
      const providerError = currentUrl.searchParams.get('error_description') || currentUrl.searchParams.get('error');
      if (providerError) throw new ModelError(providerError, 400);
      const tokens = await client.authorizationCodeGrant(cfg, currentUrl, {
        pkceCodeVerifier: tx.verifier,
        expectedState: tx.state,
        expectedNonce: tx.nonce,
        idTokenExpected: true,
      });
      return tokens.claims();
    },

    /** Where to send the browser to end the provider's session too. */
    async logoutUrl() {
      const { clientId, issuer, appUrl } = oidcSettings();
      const returnTo = `${appUrl}/login.html`;
      const cfg = await config();
      if (cfg.serverMetadata().end_session_endpoint) {
        return client.buildEndSessionUrl(cfg, { client_id: clientId, post_logout_redirect_uri: returnTo }).href;
      }
      // Auth0 tenants without RP-initiated logout enabled
      const u = new URL('/v2/logout', issuer);
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('returnTo', returnTo);
      return u.href;
    },
  };
}
