import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ModelError } from '../src/model/DualMatrix.js';
import { GraphRepo, loadSeedModel } from './graphRepo.js';
import { authRouter, requireUser, publicUser } from './auth.js';
import { createOidc } from './oidc.js';
import { billingRouter, stripeWebhook, planFor, usageFor, withQuota, billingEnabled } from './billing.js';
import { analyzeEdge } from './ai.js';
import { marketBrief } from './market.js';
import { ingest, NoMatches } from './ingest.js';
import { aiMode, config as aiConfig } from './claude.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp({ db, seedFile = path.join(root, 'data', 'seed.json'), feedsFile = path.join(root, 'data', 'feeds.json') }) {
  const repo = new GraphRepo(db);
  const oidc = createOidc(db); // null unless AUTH0_* is configured
  const prod = process.env.NODE_ENV === 'production';
  // AGPL-3.0 §13: users of a hosted copy must be offered its source. Shown as a "Source" link in the UI.
  const sourceUrl = /^https?:\/\//i.test(process.env.SOURCE_URL ?? '') ? process.env.SOURCE_URL : '';
  if (prod && !sourceUrl) console.warn('SOURCE_URL is not set: AGPL-3.0 requires offering the source to users of a hosted copy.');

  const loadFeeds = async () => {
    try {
      const feeds = JSON.parse(await readFile(feedsFile, 'utf8'));
      return Array.isArray(feeds) ? feeds : [];
    } catch {
      return [];
    }
  };

  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': prod ? [] : null } },
      strictTransportSecurity: prod,
    }),
  );

  // Stripe signs the raw body, so the webhook goes before express.json().
  app.post('/api/billing/webhook', ...stripeWebhook(db));

  app.use(express.json({ limit: '200kb' }));

  // CSRF defence in depth (the session cookie is already SameSite=Lax): refuse cross-origin writes.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next();
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* "null" or garbage origin */
    }
    if (host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin request refused' });
    next();
  });

  app.use(express.static(path.join(root, 'public')));
  app.use('/model', express.static(path.join(root, 'src', 'model')));
  app.use('/vendor/d3', express.static(path.join(root, 'node_modules', 'd3', 'dist')));

  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------------------------------------------------------------- public
  app.get('/api/status', h(async (_req, res) => {
    const { model, webSearchTool } = aiConfig();
    res.json({ ai: aiMode(), model, webSearchTool, billing: billingEnabled(), auth: oidc ? 'auth0' : 'local', sourceUrl, feeds: await loadFeeds() });
  }));

  app.use(
    '/api/auth',
    authRouter({
      db,
      oidc,
      onWorkspaceCreated: async (ws) => repo.replaceAll(ws, await loadSeedModel(seedFile)),
    }),
  );

  // ---------------------------------------------------------------- everything below needs a session
  app.use('/api', requireUser(db));

  app.use('/api/billing', billingRouter({ db }));

  const account = async (user) => {
    const plan = planFor(user);
    const sub = user.subscription;
    return {
      user: publicUser(user),
      plan: { id: plan.id, label: plan.label, maxStories: plan.maxStories, webSearch: plan.webSearch },
      subscription: sub ? { status: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd, currentPeriodEnd: sub.currentPeriodEnd } : null,
      usage: await usageFor(db, user),
      canManageBilling: Boolean(user.stripeCustomerId),
    };
  };
  app.get('/api/me', h(async (req, res) => res.json(await account(req.user))));

  const graphPayload = async (ws, m) => ({
    stories: m.stories,
    edges: m.edges(),
    centrality: m.centrality(),
    matrices: { influence: m.influence, affinity: m.affinity },
    inboxCount: await repo.countInbox(ws),
  });

  /** Backtest date: YYYY-MM-DD, a real date, in the past, at most 3 years back. */
  const parseAsOf = (v) => {
    if (v === undefined || v === null || v === '') return undefined;
    const s = String(v);
    const t = Date.parse(`${s}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) {
      throw new ModelError('asOf must be a date like 2026-01-31');
    }
    const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    if (t >= today) throw new ModelError('asOf must be in the past');
    if (t < today - 3 * 365 * 864e5) throw new ModelError('asOf can be at most 3 years back');
    return s;
  };

  const requireWebSearch = (req, wanted) => {
    if (wanted && !planFor(req.user).webSearch) throw new ModelError('Web search grounding is a Pro feature. Upgrade to use it.', 402);
  };

  const ensureRoomForStory = (req, m) => {
    const plan = planFor(req.user);
    if (m.size >= plan.maxStories) throw new ModelError(`The ${plan.label} plan holds up to ${plan.maxStories} stories.${plan.id === 'free' ? ' Upgrade to Pro for more.' : ''}`, 402);
  };

  // ---------------------------------------------------------------- graph
  app.get('/api/graph', h(async (req, res) => res.json(await graphPayload(req.ws, await repo.load(req.ws)))));

  app.get('/api/stories', h(async (req, res) => res.json((await repo.load(req.ws)).stories)));
  app.get('/api/stories/:id', h(async (req, res) => res.json((await repo.load(req.ws)).getStory(req.params.id))));

  app.post('/api/stories', h(async (req, res) => {
    const m = await repo.load(req.ws);
    ensureRoomForStory(req, m);
    const story = m.addStory(req.body);
    await repo.saveStory(req.ws, story);
    res.status(201).json({ result: story, graph: await graphPayload(req.ws, m) });
  }));

  app.put('/api/stories/:id', h(async (req, res) => {
    const m = await repo.load(req.ws);
    const story = m.updateStory(req.params.id, req.body ?? {});
    await repo.saveStory(req.ws, story);
    res.json({ result: story, graph: await graphPayload(req.ws, m) });
  }));

  app.delete('/api/stories/:id', h(async (req, res) => {
    const m = await repo.load(req.ws);
    const removed = m.removeStory(req.params.id);
    await repo.deleteStory(req.ws, removed.id);
    res.json({ result: removed, graph: await graphPayload(req.ws, m) });
  }));

  // ---------------------------------------------------------------- links
  app.get('/api/links', h(async (req, res) => {
    res.json((await repo.load(req.ws)).getLink(String(req.query.source), String(req.query.target)));
  }));

  app.put('/api/links', h(async (req, res) => {
    const { source, target, ...values } = req.body ?? {};
    const [a, b] = [String(source), String(target)];
    const m = await repo.load(req.ws);
    const result = m.setLink(a, b, values);
    await repo.syncLink(req.ws, m, a, b);
    res.json({ result, graph: await graphPayload(req.ws, m) });
  }));

  app.delete('/api/links', h(async (req, res) => {
    const [a, b] = [String(req.query.source), String(req.query.target)];
    const m = await repo.load(req.ws);
    m.removeLink(a, b);
    await repo.syncLink(req.ws, m, a, b);
    res.json({ result: null, graph: await graphPayload(req.ws, m) });
  }));

  // ---------------------------------------------------------------- analysis
  app.get('/api/ripple/:id', h(async (req, res) => {
    const m = await repo.load(req.ws);
    res.json(m.ripple(req.params.id, { hops: Number(req.query.hops) || 3, decay: Number(req.query.decay) || 0.6 }));
  }));

  app.get('/api/suggestions', h(async (req, res) => {
    res.json((await repo.load(req.ws)).suggestLinks({ min: Number(req.query.min) || 0.2 }));
  }));

  app.post('/api/ask', h(async (req, res) => {
    const { source, target, question, horizon, useWebSearch } = req.body ?? {};
    requireWebSearch(req, useWebSearch);
    const m = await repo.load(req.ws);
    const args = {
      source: String(source),
      target: String(target),
      question: String(question ?? '').slice(0, 1000),
      horizon: String(horizon || '12 months').slice(0, 40),
      useWebSearch: Boolean(useWebSearch),
    };
    m.getLink(args.source, args.target); // 404 before spending quota
    const out = await withQuota(db, req.user, 'ai', () => analyzeEdge(m, args));
    const [x, y] = args.source < args.target ? [args.source, args.target] : [args.target, args.source];
    await repo.saveBrief(req.ws, 'outcomes', `edge:${x}|${y}`, out);
    res.json(out);
  }));

  /**
   * Market brief for one story ({storyId}) or an edge ({source, target}).
   * body: { storyId? | source?, target?, question?, horizon?, useWebSearch?, asOf? }
   * asOf (YYYY-MM-DD) = backtest: brief as if written on that date; web search not allowed.
   */
  app.post('/api/market-brief', h(async (req, res) => {
    const { storyId, source, target, question, horizon, useWebSearch, asOf } = req.body ?? {};
    requireWebSearch(req, useWebSearch);
    if (!storyId && !(source && target)) throw new ModelError('Give a storyId, or a source and target');
    const asOfDate = parseAsOf(asOf);
    if (asOfDate && useWebSearch) throw new ModelError('asOf (backtest) cannot be combined with web search: search results would include later news');
    const m = await repo.load(req.ws);
    const args = {
      storyId: storyId ? String(storyId) : undefined,
      source: storyId ? undefined : String(source),
      target: storyId ? undefined : String(target),
      question: String(question ?? '').slice(0, 1000),
      horizon: String(horizon || '3 months').slice(0, 40),
      useWebSearch: Boolean(useWebSearch),
      asOf: asOfDate,
    };
    if (args.storyId) m.getStory(args.storyId);
    else m.getLink(args.source, args.target);
    const out = await withQuota(db, req.user, 'market', () => marketBrief(m, args));
    await repo.saveBrief(req.ws, 'market', out.key, out);
    res.json(out);
  }));

  /** Saved analyses for a story ("story:<id>") or edge ("edge:<a>|<b>", a < b), newest first. */
  app.get('/api/briefs', h(async (req, res) => {
    res.json(await repo.listBriefs(req.ws, String(req.query.key ?? ''), Math.min(25, Number(req.query.limit) || 10)));
  }));

  // ---------------------------------------------------------------- ingest + inbox
  app.post('/api/ingest', h(async (req, res) => {
    const body = { ...(req.body ?? {}) };
    if (body.mode === 'search') requireWebSearch(req, true);
    // only server-configured feeds: users must not be able to make the server fetch arbitrary URLs as "feeds"
    const allFeeds = await loadFeeds();
    body.feeds = (Array.isArray(body.feeds) ? body.feeds : []).filter((f) => allFeeds.includes(f));
    const m = await repo.load(req.ws);
    const run = () => ingest(m, body, { allFeeds });
    let candidates;
    try {
      candidates = aiMode() === 'off' ? await run() : await withQuota(db, req.user, 'ai', run);
    } catch (err) {
      // Nothing matched the topic: an empty result, not an error. withQuota has already refunded the credit.
      if (!(err instanceof NoMatches)) throw err;
      return res.json({ added: 0, note: err.message, inbox: await repo.listInbox(req.ws) });
    }
    await repo.addToInbox(req.ws, candidates);
    res.status(201).json({ added: candidates.length, inbox: await repo.listInbox(req.ws) });
  }));

  app.get('/api/inbox', h(async (req, res) => res.json(await repo.listInbox(req.ws))));

  /**
   * Accept a candidate.
   * body: { edits?: {title,summary,region,tags,date}, linkIndexes?: number[], mergeInto?: storyId }
   */
  app.post('/api/inbox/:id/accept', h(async (req, res) => {
    const cand = await repo.getCandidate(req.ws, req.params.id);
    if (!cand) throw new ModelError('Inbox item not found', 404);
    const { edits = {}, linkIndexes = [], mergeInto } = req.body ?? {};
    const m = await repo.load(req.ws);

    let story;
    if (mergeInto) {
      story = m.addReferences(String(mergeInto), cand.references);
    } else {
      ensureRoomForStory(req, m);
      story = m.addStory({
        title: edits.title ?? cand.title,
        summary: edits.summary ?? cand.summary,
        region: edits.region ?? cand.region,
        tags: edits.tags ?? cand.tags,
        date: edits.date ?? cand.date,
        references: cand.references,
      });
    }
    await repo.saveStory(req.ws, story);

    for (const idx of Array.isArray(linkIndexes) ? linkIndexes : []) {
      const l = cand.proposedLinks?.[Number(idx)];
      if (!l || !m.has(l.storyId) || l.storyId === story.id) continue;
      m.setLink(story.id, l.storyId, {
        influenceAB: l.influenceToExisting,
        influenceBA: l.influenceFromExisting,
        affinity: l.affinity,
        note: l.rationale,
      });
      await repo.syncLink(req.ws, m, story.id, l.storyId);
    }

    await repo.removeCandidate(req.ws, cand.id);
    res.json({ result: story, inbox: await repo.listInbox(req.ws), graph: await graphPayload(req.ws, m) });
  }));

  app.delete('/api/inbox/:id', h(async (req, res) => {
    if (!(await repo.removeCandidate(req.ws, req.params.id))) throw new ModelError('Inbox item not found', 404);
    res.json({ inbox: await repo.listInbox(req.ws) });
  }));

  app.delete('/api/inbox', h(async (req, res) => {
    await repo.clearInbox(req.ws);
    res.json({ inbox: [] });
  }));

  // ---------------------------------------------------------------- errors
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err instanceof ModelError ? err.status : err.type === 'entity.parse.failed' ? 400 : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && prod ? 'Internal error' : err.message || 'Internal error' });
  });

  return app;
}
