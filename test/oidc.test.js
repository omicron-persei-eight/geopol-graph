// Full OIDC sign-in flow against a local mock provider (real signed ID tokens, PKCE, state, nonce).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { OAuth2Server } from 'oauth2-mock-server';
import { ObjectId } from 'mongodb';

const provider = new OAuth2Server();
await provider.issuer.keys.generate('RS256');
await provider.start(0, '127.0.0.1');
process.env.AUTH0_ISSUER_BASE_URL = provider.issuer.url;
process.env.AUTH0_CLIENT_ID = 'test-client';
process.env.AUTH0_CLIENT_SECRET = 'test-secret';

const { startServer } = await import('./helpers.js');

let srv;
let identity; // claims the mock provider puts in the next ID token
provider.service.on('beforeTokenSigning', (token) => Object.assign(token.payload, identity));

before(async () => {
  srv = await startServer();
  process.env.APP_URL = srv.base; // the callback URL is built from APP_URL
});
after(async () => {
  await srv.stop();
  await provider.stop();
});

/** A browser: follows redirects by hand and keeps cookies per name. */
function browser() {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const [name, ...rest] = pair.split('=');
      const value = rest.join('=');
      const expired = !value || attrs.some((a) => /expires=thu, 01 jan 1970/i.test(a.trim()));
      if (expired) jar.delete(name.trim());
      else jar.set(name.trim(), value);
    }
  };
  async function go(url, init = {}) {
    let next = new URL(url, srv.base).href;
    for (let hops = 0; hops < 6; hops++) {
      const ours = next.startsWith(srv.base);
      const res = await fetch(next, { ...init, redirect: 'manual', headers: { ...(init.headers ?? {}), ...(ours && jar.size ? { cookie: cookieHeader() } : {}) } });
      if (ours) absorb(res);
      const loc = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !loc) return { res, url: next };
      next = new URL(loc, next).href;
      init = {};
    }
    throw new Error('too many redirects');
  }
  return { go, jar };
}

const signIn = async (claims, path = '/api/auth/login') => {
  identity = claims;
  const b = browser();
  const { url } = await b.go(path);
  return { b, landed: new URL(url) };
};

test('status reports auth0; password routes are off', async () => {
  const st = await (await fetch(`${srv.base}/api/status`)).json();
  assert.equal(st.auth, 'auth0');
  const r = await fetch(`${srv.base}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"a@example.com","password":"long enough pw"}' });
  assert.equal(r.status, 404);
});

test('first sign-in creates an account with a seeded workspace; second reuses it', async () => {
  const claims = { sub: 'auth0|alice', email: 'Alice@Example.com', email_verified: true };
  const first = await signIn(claims, '/api/auth/login?signup=1');
  assert.equal(first.landed.pathname, '/', 'redirected into the app');
  assert.ok(!first.b.jar.has('oidc_tx'), 'transaction cookie cleared');
  const me = await (await first.b.go('/api/me')).res.json();
  assert.equal(me.user.email, 'alice@example.com');
  assert.equal(me.plan.id, 'free');
  const graph = await (await first.b.go('/api/graph')).res.json();
  assert.ok(graph.stories.length > 0);

  await signIn(claims);
  assert.equal(await srv.db.users.countDocuments({ oidcSub: 'auth0|alice' }), 1);
  assert.ok(!(await srv.db.users.findOne({ oidcSub: 'auth0|alice' })).passwordHash);
});

test('unverified email is refused and creates nothing', async () => {
  const { landed } = await signIn({ sub: 'auth0|eve', email: 'eve@example.com', email_verified: false });
  assert.equal(landed.pathname, '/login.html');
  assert.match(landed.searchParams.get('error'), /verify your email/i);
  assert.equal(await srv.db.users.countDocuments({ email: 'eve@example.com' }), 0);
});

test('a verified email links to an existing account instead of duplicating it', async () => {
  await srv.db.users.insertOne({ email: 'old@example.com', passwordHash: 'x', workspaceId: new ObjectId(), createdAt: new Date() });
  await signIn({ sub: 'google-oauth2|old', email: 'old@example.com', email_verified: true });
  const u = await srv.db.users.findOne({ email: 'old@example.com' });
  assert.equal(u.oidcSub, 'google-oauth2|old');
  assert.equal(await srv.db.users.countDocuments({ email: 'old@example.com' }), 1);
});

test('same email from a different identity is refused, not merged', async () => {
  await signIn({ sub: 'auth0|bob', email: 'bob@example.com', email_verified: true });
  const { landed } = await signIn({ sub: 'github|bob', email: 'bob@example.com', email_verified: true });
  assert.equal(landed.pathname, '/login.html');
  assert.match(landed.searchParams.get('error'), /already linked/);
});

test('callback without a matching transaction is rejected', async () => {
  const b = browser();
  const { url } = await b.go('/api/auth/callback?code=forged&state=forged');
  assert.equal(new URL(url).pathname, '/login.html');
  assert.equal((await b.go('/api/me')).res.status, 401);
});

test('logout ends the app session and returns the provider logout URL', async () => {
  const { b } = await signIn({ sub: 'auth0|carol', email: 'carol@example.com', email_verified: true });
  const out = await (await b.go('/api/auth/logout', { method: 'POST' })).res.json();
  assert.ok(out.redirect.startsWith(provider.issuer.url), out.redirect);
  assert.match(out.redirect, /post_logout_redirect_uri=.*login\.html/);
  assert.equal((await b.go('/api/me')).res.status, 401);
});
