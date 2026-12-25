---
name: stripe-testing
description: Test or debug Geopol Graph subscriptions with Stripe in test mode - Checkout, Customer Portal, webhooks, plan changes between Free and Pro. Use when working on billing code, when a user's plan doesn't update after paying, or when setting up Stripe for a new environment.
---

# Stripe testing

Billing lives in `server/billing.js`. The plan is **derived**: `planFor(user)` reads `user.subscription` (written only by the webhook) or a manual `user.planOverride`. Nothing else grants Pro.

## Setup (test mode)
1. Dashboard → Products → create "Pro" with a recurring price. Put its `price_...` in `STRIPE_PRICE_PRO`.
2. `STRIPE_SECRET_KEY=sk_test_...`
3. Locally: `stripe listen --forward-to localhost:5173/api/billing/webhook` and copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`. In a deployed environment, add an endpoint `https://<host>/api/billing/webhook` with events `checkout.session.completed` and `customer.subscription.created|updated|deleted|paused|resumed`.
4. Enable the Customer Portal in the dashboard (Settings → Billing → Customer portal), or `/api/billing/portal` errors.
5. Set `APP_URL` to the URL the browser uses; Checkout redirects there.

All three `STRIPE_*` vars must be set for `billingEnabled()`. Restart the server after editing `.env`.

## Flow to verify by hand
Sign up → **Upgrade to Pro** → card `4242 4242 4242 4242`, any future date, any CVC → back on `/?billing=success`. The page polls `/api/me` for about 12 s, and the plan pill should flip to **Pro**. Then **Billing** → cancel in the portal → `cancelAtPeriodEnd` is true and the pill tooltip shows the end date. Failed-payment path: card `4000 0000 0000 0341`, which gives `past_due`; Pro is kept while Stripe retries.

## When the plan doesn't change
Check in this order:
1. Did the webhook arrive? Look at the `stripe listen` output or Dashboard → Webhooks → attempts. A 400 means a signature mismatch: wrong `STRIPE_WEBHOOK_SECRET`, or something parsed the body before the handler. The route must stay mounted **before** `express.json()` in `server/app.js`.
2. `db.stripeEvents.find().sort({receivedAt:-1}).limit(5)`: ids we've processed. A replayed id is skipped on purpose.
3. `db.users.findOne({email}, {stripeCustomerId:1, subscription:1})`. The user is matched by `stripeCustomerId`, which is set when Checkout is created (`ensureCustomer`). If it's missing, the subscription events have no one to attach to.
4. `subscription.plan` is null → the price id isn't `STRIPE_PRICE_PRO`.
5. Events older than `subscription.eventCreated` are ignored by design (out-of-order protection).

## Automated tests
`test/billing.test.js` signs fake events with `stripe.webhooks.generateTestHeaderString` against `whsec_test_secret` (set in `test/helpers.js`). No network or Stripe account needed. Add a case there for any new event type you handle. Checkout and Portal creation call Stripe's API and aren't unit-tested; verify them by hand with the steps above.

## Rules
- Never put live keys (`sk_live_`) in `.env` on a dev machine, and never log or echo key values.
- Don't grant plans anywhere except the webhook or `planOverride`.
