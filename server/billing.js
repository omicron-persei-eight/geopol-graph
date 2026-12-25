import { Router } from 'express';
import express from 'express';
import Stripe from 'stripe';
import { ObjectId } from 'mongodb';
import { ModelError } from '../src/model/DualMatrix.js';

// ---------------------------------------------------------------- plans

/**
 * Plan limits. Numbers are placeholders: set them from your real unit costs
 * (Claude tokens + web search at $10 per 1,000 searches) and your price.
 */
export const PLANS = {
  free: { id: 'free', label: 'Free', maxStories: 40, webSearch: false, limits: { ai: 20, market: 3 } },
  pro: { id: 'pro', label: 'Pro', maxStories: 2000, webSearch: true, limits: { ai: 500, market: 150 } },
};

export const FEATURE_LABEL = { ai: 'AI analyses', market: 'market briefs' };

// Stripe statuses that keep paid access. past_due keeps access while Stripe retries the card.
const PAID_STATUSES = new Set(['active', 'trialing', 'past_due']);

export const billingConfig = () => ({
  secretKey: process.env.STRIPE_SECRET_KEY || '',
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  pricePro: process.env.STRIPE_PRICE_PRO || '',
  appUrl: (process.env.APP_URL || `http://localhost:${process.env.PORT || 5173}`).replace(/\/$/, ''),
});

export const billingEnabled = () => {
  const c = billingConfig();
  return Boolean(c.secretKey && c.webhookSecret && c.pricePro);
};

let stripeClient;
let stripeKey;
function stripe() {
  const { secretKey } = billingConfig();
  if (!secretKey) throw new ModelError('Billing is not configured', 503);
  if (!stripeClient || stripeKey !== secretKey) {
    stripeClient = new Stripe(secretKey);
    stripeKey = secretKey;
  }
  return stripeClient;
}

export function planFor(user) {
  const sub = user?.subscription;
  if (sub && PAID_STATUSES.has(sub.status) && sub.plan && PLANS[sub.plan]) return PLANS[sub.plan];
  if (user?.planOverride && PLANS[user.planOverride]) return PLANS[user.planOverride]; // comps / staff, set by hand
  return PLANS.free;
}

// ---------------------------------------------------------------- usage quotas

export const currentPeriod = (d = new Date()) => d.toISOString().slice(0, 7); // calendar month, UTC

export async function usageFor(db, user) {
  const doc = await db.usage.findOne({ userId: user._id, period: currentPeriod() });
  const plan = planFor(user);
  return Object.fromEntries(
    Object.entries(plan.limits).map(([k, limit]) => [k, { used: doc?.counts?.[k] ?? 0, limit }]),
  );
}

/** Atomically take one unit of `feature` from this month's allowance, or throw 402. */
export async function consume(db, user, feature) {
  const plan = planFor(user);
  const limit = plan.limits[feature] ?? 0;
  const period = currentPeriod();
  const field = `counts.${feature}`;
  try {
    await db.usage.updateOne({ userId: user._id, period }, { $setOnInsert: { counts: {} } }, { upsert: true });
  } catch (err) {
    if (err?.code !== 11000) throw err; // concurrent first use of the month: the doc now exists
  }
  const doc = await db.usage.findOneAndUpdate(
    { userId: user._id, period, $or: [{ [field]: { $lt: limit } }, { [field]: { $exists: false } }] },
    { $inc: { [field]: 1 } },
    { returnDocument: 'after' },
  );
  if (!doc || limit <= 0) {
    if (doc) await refund(db, user, feature);
    throw new ModelError(
      `You've used all ${limit} ${FEATURE_LABEL[feature] ?? feature} on the ${plan.label} plan this month.${plan.id === 'free' ? ' Upgrade to Pro for more.' : ''}`,
      402,
    );
  }
}

export async function refund(db, user, feature) {
  await db.usage.updateOne({ userId: user._id, period: currentPeriod(), [`counts.${feature}`]: { $gt: 0 } }, { $inc: { [`counts.${feature}`]: -1 } });
}

/** Run `fn` against one unit of quota; the unit is given back if `fn` fails. */
export async function withQuota(db, user, feature, fn) {
  await consume(db, user, feature);
  try {
    return await fn();
  } catch (err) {
    await refund(db, user, feature).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------- Stripe

const planForPrice = (priceId) => (priceId && priceId === billingConfig().pricePro ? 'pro' : null);

/** Copy the parts of a Stripe subscription we need onto the user. Ignores events older than what we hold. */
async function applySubscription(db, sub, eventCreated) {
  const item = sub.items?.data?.[0];
  const priceId = item?.price?.id ?? null;
  const periodEnd = item?.current_period_end ?? sub.current_period_end; // moved to items in newer API versions
  const subscription = {
    id: sub.id,
    status: sub.status,
    priceId,
    plan: planForPrice(priceId),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    eventCreated,
  };
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  const who = customerId ? { stripeCustomerId: customerId } : null;
  if (!who) return;
  await db.users.updateOne(
    { ...who, $or: [{ 'subscription.eventCreated': { $lte: eventCreated } }, { 'subscription.eventCreated': { $exists: false } }] },
    { $set: { subscription } },
  );
}

export async function handleStripeEvent(db, event) {
  switch (event.type) {
    case 'checkout.session.completed': {
      const s = event.data.object;
      if (s.mode !== 'subscription' || !s.client_reference_id || !s.customer) return;
      // normally already set when the checkout was created; this covers a customer made by Stripe
      if (ObjectId.isValid(s.client_reference_id)) {
        await db.users.updateOne(
          { _id: new ObjectId(s.client_reference_id), stripeCustomerId: { $exists: false } },
          { $set: { stripeCustomerId: typeof s.customer === 'string' ? s.customer : s.customer.id } },
        );
      }
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      return applySubscription(db, event.data.object, event.created);
    default:
  }
}

/** Webhook: mounted before express.json() because the signature is over the raw body. */
export function stripeWebhook(db) {
  return [
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res) => {
      const { webhookSecret } = billingConfig();
      if (!webhookSecret) return res.status(503).json({ error: 'Billing is not configured' });
      let event;
      try {
        event = stripe().webhooks.constructEvent(req.body, req.headers['stripe-signature'], webhookSecret);
      } catch (err) {
        return res.status(400).json({ error: `Webhook signature check failed: ${err.message}` });
      }
      if (await db.stripeEvents.findOne({ _id: event.id })) return res.json({ received: true, duplicate: true });
      try {
        await handleStripeEvent(db, event);
        await db.stripeEvents.insertOne({ _id: event.id, type: event.type, receivedAt: new Date() }).catch(() => {});
        res.json({ received: true });
      } catch (err) {
        console.error('stripe webhook', event.type, err);
        res.status(500).json({ error: 'Webhook handler failed' }); // Stripe retries
      }
    },
  ];
}

/**
 * POST /api/billing/checkout → { url }  Stripe Checkout for the Pro subscription
 * POST /api/billing/portal   → { url }  Stripe Customer Portal (change card, cancel, invoices)
 */
export function billingRouter({ db }) {
  const r = Router();
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const requireBilling = () => {
    if (!billingEnabled()) throw new ModelError('Billing is not configured on this server', 503);
  };

  async function ensureCustomer(user) {
    if (user.stripeCustomerId) return user.stripeCustomerId;
    const customer = await stripe().customers.create({ email: user.email, metadata: { userId: String(user._id) } });
    const res = await db.users.findOneAndUpdate(
      { _id: user._id, stripeCustomerId: { $exists: false } },
      { $set: { stripeCustomerId: customer.id } },
      { returnDocument: 'after' },
    );
    return res?.stripeCustomerId ?? (await db.users.findOne({ _id: user._id })).stripeCustomerId;
  }

  r.post('/checkout', h(async (req, res) => {
    requireBilling();
    if (planFor(req.user).id !== 'free') throw new ModelError('You already have a paid plan. Use Manage billing to change it.', 409);
    const { pricePro, appUrl } = billingConfig();
    const customer = await ensureCustomer(req.user);
    const session = await stripe().checkout.sessions.create({
      mode: 'subscription',
      customer,
      client_reference_id: String(req.user._id),
      line_items: [{ price: pricePro, quantity: 1 }],
      allow_promotion_codes: true,
      subscription_data: { metadata: { userId: String(req.user._id) } },
      success_url: `${appUrl}/?billing=success`,
      cancel_url: `${appUrl}/?billing=cancel`,
    });
    res.json({ url: session.url });
  }));

  r.post('/portal', h(async (req, res) => {
    requireBilling();
    if (!req.user.stripeCustomerId) throw new ModelError('No billing account yet. Upgrade first.', 409);
    const session = await stripe().billingPortal.sessions.create({
      customer: req.user.stripeCustomerId,
      return_url: `${billingConfig().appUrl}/`,
    });
    res.json({ url: session.url });
  }));

  return r;
}
