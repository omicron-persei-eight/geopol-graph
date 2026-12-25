import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

test('API needs a session; status is public', async () => {
  const c = client(srv.base);
  assert.equal((await c.call('GET', '/api/graph')).status, 401);
  const st = await c.call('GET', '/api/status');
  assert.equal(st.status, 200);
  assert.equal(st.body.ai, 'mock');
  assert.equal(st.body.sourceUrl, '', 'no SOURCE_URL set in tests');
});

test('signup validates input and refuses duplicates; login and logout work', async () => {
  const c = client(srv.base);
  assert.equal((await c.call('POST', '/api/auth/signup', { email: 'nope', password: 'long enough pw' })).status, 400);
  assert.equal((await c.call('POST', '/api/auth/signup', { email: 'a@example.com', password: 'short' })).status, 400);

  const s = await c.signup('Auth@Example.com');
  assert.equal(s.status, 201);
  assert.equal(s.body.user.email, 'auth@example.com');
  assert.equal((await client(srv.base).signup('auth@example.com')).status, 409);

  const me = await c.call('GET', '/api/me');
  assert.equal(me.body.plan.id, 'free');
  assert.equal(me.body.usage.ai.used, 0);

  assert.equal((await c.call('POST', '/api/auth/logout')).status, 200);
  assert.equal((await c.call('GET', '/api/me')).status, 401);

  assert.equal((await c.login('auth@example.com', 'wrong password!!')).status, 401);
  assert.equal((await c.login('nobody@example.com')).status, 401);
  assert.equal((await c.login('auth@example.com')).status, 200);
  assert.equal((await c.call('GET', '/api/me')).status, 200);
});

test('new workspace is seeded; story + link CRUD persists to Mongo', async () => {
  const c = client(srv.base);
  await c.signup('crud@example.com');
  const g = await c.call('GET', '/api/graph');
  assert.ok(g.body.stories.length > 0);
  assert.equal(g.body.matrices.influence.length, g.body.stories.length);

  const a = await c.call('POST', '/api/stories', { title: 'Test A', tags: 'x, y' });
  assert.equal(a.status, 201);
  const b = await c.call('POST', '/api/stories', { title: 'Test B' });
  const [ida, idb] = [a.body.result.id, b.body.result.id];
  const link = await c.call('PUT', '/api/links', { source: ida, target: idb, influenceAB: 0.5, affinity: 0.3 });
  assert.equal(link.body.result.influenceAB, 0.5);

  // a fresh load from the database sees the same link, in the caller's direction
  const again = await c.call('GET', `/api/links?source=${ida}&target=${idb}`);
  assert.equal(again.body.influenceAB, 0.5);
  assert.equal(again.body.affinity, 0.3);

  const upd = await c.call('PUT', `/api/stories/${ida}`, { title: 'Test A2' });
  assert.equal(upd.body.result.title, 'Test A2');

  const del = await c.call('DELETE', `/api/stories/${idb}`);
  assert.ok(!del.body.graph.stories.some((s) => s.id === idb));
  const ws = (await srv.db.users.findOne({ email: 'crud@example.com' })).workspaceId.toString();
  assert.equal(await srv.db.links.countDocuments({ workspaceId: ws, $or: [{ a: idb }, { b: idb }] }), 0, 'links go with the story');

  assert.equal((await c.call('DELETE', `/api/links?source=${ida}&target=redsea`)).status, 200);
  assert.equal((await c.call('POST', '/api/stories', { title: '' })).status, 400);
  assert.equal((await c.call('DELETE', '/api/stories/nope')).status, 404);
});

test('workspaces are isolated between accounts', async () => {
  const alice = client(srv.base);
  const bob = client(srv.base);
  await alice.signup('alice@example.com');
  await bob.signup('bob@example.com');
  const secret = await alice.call('POST', '/api/stories', { title: 'Alice only' });
  const id = secret.body.result.id;
  assert.equal((await bob.call('GET', `/api/stories/${id}`)).status, 404);
  assert.ok(!(await bob.call('GET', '/api/graph')).body.stories.some((s) => s.title === 'Alice only'));
  assert.equal((await bob.call('DELETE', `/api/stories/${id}`)).status, 404);
  assert.equal((await alice.call('GET', `/api/stories/${id}`)).status, 200);
});

test('ask AI (mock) returns analysis, counts usage and saves the brief', async () => {
  const c = client(srv.base);
  await c.signup('ask@example.com');
  const { status, body } = await c.call('POST', '/api/ask', { source: 'gaza', target: 'redsea' });
  assert.equal(status, 200);
  assert.match(body.analysis.headline, /MOCK/);
  assert.equal((await c.call('GET', '/api/me')).body.usage.ai.used, 1);
  const saved = await c.call('GET', '/api/briefs?key=' + encodeURIComponent('edge:gaza|redsea'));
  assert.equal(saved.body.length, 1);
  assert.equal(saved.body[0].kind, 'outcomes');

  // unknown story: 404 and no quota spent
  assert.equal((await c.call('POST', '/api/ask', { source: 'gaza', target: 'nope' })).status, 404);
  assert.equal((await c.call('GET', '/api/me')).body.usage.ai.used, 1);
});

test('market brief for a story and for an edge', async () => {
  const c = client(srv.base);
  await c.signup('market@example.com');
  const s = await c.call('POST', '/api/market-brief', { storyId: 'redsea', horizon: '3 months' });
  assert.equal(s.status, 200);
  assert.equal(s.body.key, 'story:redsea');
  assert.ok(s.body.brief.bluf);
  assert.ok(s.body.brief.impacts.length > 0);
  assert.ok(s.body.brief.theRoom.length > 0);
  assert.match(s.body.disclaimer, /Not investment advice/);

  // backtest mode: validated date in the past, never with web search
  const bt = await c.call('POST', '/api/market-brief', { storyId: 'redsea', asOf: '2026-01-15' });
  assert.equal(bt.status, 200);
  assert.equal(bt.body.asOf, '2026-01-15');
  for (const asOf of ['2026-02-30', 'last week', '2999-01-01']) {
    assert.equal((await c.call('POST', '/api/market-brief', { storyId: 'redsea', asOf })).status, 400, asOf);
  }
  await srv.db.users.updateOne({ email: 'market@example.com' }, { $set: { planOverride: 'pro' } });
  assert.equal((await c.call('POST', '/api/market-brief', { storyId: 'redsea', asOf: '2026-01-15', useWebSearch: true })).status, 400);

  const e = await c.call('POST', '/api/market-brief', { source: 'redsea', target: 'gaza' });
  assert.equal(e.body.key, 'edge:gaza|redsea');
  assert.equal((await c.call('POST', '/api/market-brief', {})).status, 400);
  assert.equal((await c.call('GET', '/api/me')).body.usage.market.used, 3, 'rejected backtests spend no quota');
});

test('free plan: quota exhaustion, web search and story limit return 402', async () => {
  const c = client(srv.base);
  await c.signup('limits@example.com');
  // free plan has 3 market briefs a month
  for (let i = 0; i < 3; i++) assert.equal((await c.call('POST', '/api/market-brief', { storyId: 'opec' })).status, 200);
  const over = await c.call('POST', '/api/market-brief', { storyId: 'opec' });
  assert.equal(over.status, 402);
  assert.match(over.body.error, /Upgrade/);

  assert.equal((await c.call('POST', '/api/ask', { source: 'gaza', target: 'redsea', useWebSearch: true })).status, 402);
  assert.equal((await c.call('POST', '/api/ingest', { mode: 'search', query: 'arctic' })).status, 402);

  const me = (await c.call('GET', '/api/me')).body;
  const room = me.plan.maxStories - (await c.call('GET', '/api/graph')).body.stories.length;
  for (let i = 0; i < room; i++) assert.equal((await c.call('POST', '/api/stories', { title: `Filler ${i}` })).status, 201);
  assert.equal((await c.call('POST', '/api/stories', { title: 'One too many' })).status, 402);
});

test('ingest (mock, Pro) -> inbox -> accept creates story with refs', async () => {
  const c = client(srv.base);
  await c.signup('ingest@example.com');
  await srv.db.users.updateOne({ email: 'ingest@example.com' }, { $set: { planOverride: 'pro' } });
  const ing = await c.call('POST', '/api/ingest', { mode: 'search', query: 'arctic shipping' });
  assert.equal(ing.status, 201);
  const cand = ing.body.inbox[0];
  assert.equal(cand.references[0].verified, false, 'mock URL was never retrieved, so it is unverified');
  const acc = await c.call('POST', `/api/inbox/${cand.id}/accept`, { edits: { title: 'Arctic shipping routes' } });
  assert.equal(acc.body.result.title, 'Arctic shipping routes');
  assert.equal(acc.body.result.references.length, 1);
  assert.equal(acc.body.inbox.length, 0);
  assert.equal((await c.call('DELETE', '/api/inbox/nope')).status, 404);
});

test('ingest validates input and blocks private URLs', async () => {
  const c = client(srv.base);
  await c.signup('ingest2@example.com');
  assert.equal((await c.call('POST', '/api/ingest', { mode: 'nope' })).status, 400);
  assert.equal((await c.call('POST', '/api/ingest', { mode: 'url', url: 'http://127.0.0.1:1/x' })).status, 400);
  assert.equal((await c.call('GET', '/api/me')).body.usage.ai.used, 0, 'failed calls are refunded');
});

test('cross-origin writes are refused', async () => {
  const c = client(srv.base);
  await c.signup('csrf@example.com');
  const r = await c.call('POST', '/api/stories', { title: 'x' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});
