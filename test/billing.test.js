import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { startServer, client } from './helpers.js';

let srv;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

const stripe = new Stripe('sk_test_dummy');
let seq = 0;

async function sendEvent(type, object, { created = Math.floor(Date.now() / 1000), secret = process.env.STRIPE_WEBHOOK_SECRET, id } = {}) {
  const payload = JSON.stringify({ id: id ?? `evt_${++seq}`, object: 'event', type, created, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const res = await fetch(`${srv.base}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    body: payload,
  });
  return { status: res.status, body: await res.json() };
}

const sub = (customer, status, { price = process.env.STRIPE_PRICE_PRO, periodEnd = 1900000000 } = {}) => ({
  id: 'sub_1',
  object: 'subscription',
  customer,
  status,
  cancel_at_period_end: false,
  items: { data: [{ price: { id: price }, current_period_end: periodEnd }] },
});

test('webhook rejects a bad signature', async () => {
  const r = await sendEvent('customer.subscription.updated', sub('cus_x', 'active'), { secret: 'whsec_wrong' });
  assert.equal(r.status, 400);
});

test('subscription events move a user between Free and Pro; stale events are ignored', async () => {
  const c = client(srv.base);
  await c.signup('payer@example.com');
  await srv.db.users.updateOne({ email: 'payer@example.com' }, { $set: { stripeCustomerId: 'cus_payer' } });
  assert.equal((await c.call('GET', '/api/me')).body.plan.id, 'free');

  const t0 = Math.floor(Date.now() / 1000);
  assert.equal((await sendEvent('customer.subscription.created', sub('cus_payer', 'active'), { created: t0 })).status, 200);
  let me = (await c.call('GET', '/api/me')).body;
  assert.equal(me.plan.id, 'pro');
  assert.equal(me.usage.market.limit, 150);
  assert.equal(me.subscription.status, 'active');

  // web search is now allowed
  assert.equal((await c.call('POST', '/api/ask', { source: 'gaza', target: 'redsea', useWebSearch: true })).status, 200);

  // an older event arriving late must not undo a newer state
  await sendEvent('customer.subscription.deleted', sub('cus_payer', 'canceled'), { created: t0 + 10 });
  assert.equal((await c.call('GET', '/api/me')).body.plan.id, 'free');
  await sendEvent('customer.subscription.updated', sub('cus_payer', 'active'), { created: t0 + 5 });
  assert.equal((await c.call('GET', '/api/me')).body.plan.id, 'free', 'out-of-order event ignored');

  // a price we don't sell does not grant Pro
  await sendEvent('customer.subscription.updated', sub('cus_payer', 'active', { price: 'price_other' }), { created: t0 + 20 });
  assert.equal((await c.call('GET', '/api/me')).body.plan.id, 'free');
});

test('duplicate event ids are processed once', async () => {
  const first = await sendEvent('customer.subscription.updated', sub('cus_none', 'active'), { id: 'evt_dupe' });
  const second = await sendEvent('customer.subscription.updated', sub('cus_none', 'active'), { id: 'evt_dupe' });
  assert.equal(first.status, 200);
  assert.equal(second.body.duplicate, true);
});

test('checkout.session.completed links a Stripe customer to the user', async () => {
  const c = client(srv.base);
  const s = await c.signup('checkout@example.com');
  await sendEvent('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: s.body.user.id, customer: 'cus_new' });
  const u = await srv.db.users.findOne({ email: 'checkout@example.com' });
  assert.equal(u.stripeCustomerId, 'cus_new');
});

test('portal needs a billing account', async () => {
  const c = client(srv.base);
  await c.signup('portal@example.com');
  assert.equal((await c.call('POST', '/api/billing/portal')).status, 409);
});
