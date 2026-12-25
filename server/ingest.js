/**
 * Ingest: turn news into candidate stories (with references) for the review inbox.
 *
 *   mode "search" — Claude uses the web search tool to find current stories on a topic.
 *                   Every reference is checked against the URLs the search actually
 *                   returned; anything else is marked unverified.
 *   mode "feeds"  — Pull RSS/Atom feeds (data/feeds.json). With AI, Claude clusters the
 *                   headlines into stories; references are the feed items themselves.
 *                   Without AI, each feed item becomes a candidate as-is.
 *   mode "url"    — Fetch one article page, strip it to text, and have Claude extract the story.
 *
 * Candidates never touch the matrix directly. The user accepts / merges / rejects them.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { XMLParser } from 'fast-xml-parser';
import { ModelError } from '../src/model/DualMatrix.js';
import { aiMode, callClaude, extractJson, webSearchTool, normalizeUrl } from './claude.js';

const UA = 'GeopolGraph/1.0 (+news relationship explorer)';
const FETCH_TIMEOUT_MS = 12_000;
const MAX_PAGE_BYTES = 2_000_000;

const SYSTEM = `You are a news-desk researcher building a map of political and geopolitical stories.
You extract distinct, ongoing STORIES (not individual articles) and attach the source articles as references.
Rules:
- Be neutral and factual; titles are short neutral headlines (max ~90 chars), no editorializing.
- Only reference URLs you actually retrieved or that were given to you. Never invent URLs.
- If a candidate is the same story as one in the existing list, set "duplicateOf" to that story's id.
- Propose links to existing stories only when there is a real mechanism; explain it in "rationale".
  influence values are -1..1 (+ intensifies/escalates, - dampens/de-escalates); affinity 0..1 (thematic overlap).
- Reply with ONLY a JSON object, no prose.`;

const CANDIDATE_SCHEMA = `{
  "stories": [
    {
      "title": "neutral headline for the ongoing story",
      "summary": "2-3 sentence factual summary",
      "region": "primary region or country",
      "tags": ["lowercase", "keywords", "actors"],
      "date": "YYYY-MM-DD of latest development",
      "sources": [ { "url": "...", "title": "...", "publisher": "...", "publishedAt": "..." } ],
      "duplicateOf": null,
      "links": [ { "storyId": "existing story id", "influenceToExisting": 0.0, "influenceFromExisting": 0.0, "affinity": 0.0, "rationale": "..." } ]
    }
  ]
}`;

const existingContext = (model) =>
  model.stories
    .slice(0, 150)
    .map((s) => `- id=${s.id} | ${s.title}${s.region ? ` | ${s.region}` : ''}${s.tags.length ? ` | ${s.tags.join(', ')}` : ''}`)
    .join('\n') || '- (none yet)';

// ---------------------------------------------------------------------------- entry point

export async function ingest(model, { mode, query = '', url = '', feeds = [], limit = 6 }, { allFeeds = [] } = {}) {
  limit = Math.max(1, Math.min(15, Number(limit) || 6));
  let raw;
  if (mode === 'search') raw = await ingestSearch(model, String(query).trim(), limit);
  else if (mode === 'feeds') raw = await ingestFeeds(model, String(query).trim(), limit, feeds.length ? feeds : allFeeds);
  else if (mode === 'url') raw = await ingestUrl(model, String(url).trim());
  else throw new ModelError('mode must be "search", "feeds" or "url"');

  return finalize(model, raw.stories, {
    mode,
    query: query || url,
    retrieved: raw.retrieved,
    ai: raw.ai,
    model: raw.model,
  });
}

// ---------------------------------------------------------------------------- search

async function ingestSearch(model, query, limit) {
  if (!query) throw new ModelError('A search topic is required');
  const ai = aiMode();
  if (ai === 'off') throw new ModelError('Web search ingest needs ANTHROPIC_API_KEY (or AI_PROVIDER=mock).', 503);
  if (ai === 'mock') return mockSearch(query);

  const prompt = `Today's date: ${new Date().toISOString().slice(0, 10)}
Topic to research: "${query}"

Search the web for the most recent reporting on this topic and identify up to ${limit} distinct political or geopolitical stories.
Prefer established news organizations and primary sources (governments, international bodies). Cite 1-4 sources per story,
using only URLs that appeared in your search results.

Existing stories in the user's map (for duplicateOf and links):
${existingContext(model)}

Respond with JSON in exactly this shape:
${CANDIDATE_SCHEMA}`;

  const res = await callClaude({ system: SYSTEM, prompt, tools: [webSearchTool({ maxUses: 6 })], maxTokens: 6000 });
  const json = extractJson(res.text);
  if (!json?.stories) throw new ModelError('Claude did not return any stories in the expected format. Try again or narrow the topic.', 502);

  // retrieved = everything the search tool actually returned (plus cited URLs)
  const retrieved = new Map(res.searchResults);
  for (const c of res.citations) retrieved.set(normalizeUrl(c.url), { url: c.url, title: c.title });
  return { stories: json.stories, retrieved, ai: 'anthropic', model: res.model };
}

// ---------------------------------------------------------------------------- feeds

/** The topic filter found nothing. Not a failure: the route answers 200 with this message, and no AI credit is spent. */
export class NoMatches extends ModelError {
  constructor(message) {
    super(message, 200);
    this.name = 'NoMatches';
  }
}

/**
 * One case-insensitive matcher per topic word. Short words ("AI", "EU", "UK") must match as whole words,
 * so "eu" doesn't hit "neutral"; longer words also match as prefixes ("sanction" hits "sanctions").
 */
export function topicMatchers(query) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(query)
    .split(/[\s,]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .map((w) => (w.length <= 3 ? new RegExp(`\\b${esc(w)}\\b`, 'i') : new RegExp(`\\b${esc(w)}`, 'i')));
}

async function ingestFeeds(model, query, limit, feedUrls) {
  if (!feedUrls.length) throw new ModelError('No feeds configured (see data/feeds.json)');
  const settled = await Promise.allSettled(feedUrls.map((f) => fetchFeed(f)));
  let items = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  const failed = settled
    .map((r, i) => (r.status === 'rejected' ? `${feedUrls[i]}: ${r.reason?.message}` : null))
    .filter(Boolean);
  if (!items.length) throw new ModelError(`Could not read any feeds. ${failed.join('; ')}`, 502);

  const matchers = topicMatchers(query);
  if (matchers.length) {
    const read = items.length;
    items = items.filter((it) => matchers.some((re) => re.test(`${it.title} ${it.description}`)));
    if (!items.length) {
      const sources = feedUrls.length - failed.length;
      throw new NoMatches(
        `None of the ${read} headlines from ${sources} feed${sources === 1 ? '' : 's'} mention "${query}". ` +
          'These are world-news feeds, so company and product names are rare. Check the spelling, try a broader topic ' +
          '(e.g. "chips", "taiwan", "sanctions"), leave the topic empty, or use Article URL for a specific story.',
      );
    }
  }

  // newest first, de-duplicated by URL, capped
  const seen = new Set();
  items = items
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
    .filter((it) => !seen.has(normalizeUrl(it.url)) && seen.add(normalizeUrl(it.url)))
    .slice(0, 60);

  const retrieved = new Map(items.map((it) => [normalizeUrl(it.url), it]));
  const asRef = (it) => ({ url: it.url, title: it.title, publisher: it.publisher, publishedAt: it.publishedAt });

  if (aiMode() !== 'anthropic') {
    // No AI: one candidate per feed item.
    return {
      ai: aiMode(),
      retrieved,
      stories: items.slice(0, limit).map((it) => ({
        title: it.title,
        summary: it.description,
        date: toDate(it.publishedAt),
        sources: [asRef(it)],
      })),
    };
  }

  const list = items
    .map((it, i) => `[${i}] ${it.title} — ${it.publisher}${it.publishedAt ? `, ${it.publishedAt}` : ''}\n    ${it.description.slice(0, 280)}`)
    .join('\n');

  const prompt = `Today's date: ${new Date().toISOString().slice(0, 10)}
Below are recent headlines from news feeds${query ? ` filtered for "${query}"` : ''}. Group them into up to ${limit} distinct
political or geopolitical stories (skip sport, entertainment and lifestyle). For each story's "sources", give
{"idx": <headline number>} entries instead of URLs.

Headlines:
${list}

Existing stories in the user's map (for duplicateOf and links):
${existingContext(model)}

Respond with JSON in exactly this shape (but with sources as [{"idx": 3}, ...]):
${CANDIDATE_SCHEMA}`;

  const res = await callClaude({ system: SYSTEM, prompt, maxTokens: 6000 });
  const json = extractJson(res.text);
  if (!json?.stories) throw new ModelError('Claude did not return stories in the expected format.', 502);
  for (const s of json.stories) {
    s.sources = (s.sources ?? []).map((r) => items[Number(r?.idx)]).filter(Boolean).map(asRef);
  }
  if (failed.length) console.warn('[ingest] some feeds failed:', failed);
  return { stories: json.stories, retrieved, ai: 'anthropic', model: res.model };
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text' });
const text = (v) => (v == null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v));

export function parseFeed(body, feedUrl = '') {
  const doc = xml.parse(body);
  const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  if (doc.rss?.channel) {
    const ch = doc.rss.channel;
    const publisher = text(ch.title) || hostOf(feedUrl);
    return asArray(ch.item).map((it) => ({
      title: stripHtml(text(it.title)),
      url: text(it.link) || text(it.guid),
      description: stripHtml(text(it.description)).slice(0, 600),
      publishedAt: text(it.pubDate) || text(it['dc:date']),
      publisher,
    }));
  }
  if (doc['rdf:RDF']) {
    // RSS 1.0 (RDF): items sit beside the channel, not inside it
    const rdf = doc['rdf:RDF'];
    const publisher = text(rdf.channel?.title) || hostOf(feedUrl);
    return asArray(rdf.item).map((it) => ({
      title: stripHtml(text(it.title)),
      url: text(it.link) || it['@_rdf:about'] || '',
      description: stripHtml(text(it.description)).slice(0, 600),
      publishedAt: text(it['dc:date']),
      publisher,
    }));
  }
  if (doc.feed) {
    const publisher = text(doc.feed.title) || hostOf(feedUrl);
    return asArray(doc.feed.entry).map((e) => {
      const links = asArray(e.link);
      const alt = links.find((l) => !l['@_rel'] || l['@_rel'] === 'alternate') ?? links[0];
      return {
        title: stripHtml(text(e.title)),
        url: alt?.['@_href'] ?? '',
        description: stripHtml(text(e.summary) || text(e.content)).slice(0, 600),
        publishedAt: text(e.updated) || text(e.published),
        publisher,
      };
    });
  }
  throw new Error('Not an RSS or Atom feed');
}

async function fetchFeed(feedUrl) {
  const body = await safeFetchText(feedUrl, /xml|rss|atom|text/);
  return parseFeed(body, feedUrl).filter((it) => it.title && /^https?:\/\//.test(it.url));
}

// ---------------------------------------------------------------------------- single URL

async function ingestUrl(model, url) {
  if (!/^https?:\/\//i.test(url)) throw new ModelError('A full http(s) URL is required');
  const html = await safeFetchText(url, /html|text/);
  const meta = pageMeta(html, url);
  const body = stripHtml(html.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 15_000);
  const ref = { url, title: meta.title || url, publisher: meta.publisher, publishedAt: meta.publishedAt };
  const retrieved = new Map([[normalizeUrl(url), ref]]);

  if (aiMode() !== 'anthropic') {
    return { ai: aiMode(), retrieved, stories: [{ title: meta.title || url, summary: meta.description, date: toDate(meta.publishedAt), sources: [ref] }] };
  }

  const prompt = `Today's date: ${new Date().toISOString().slice(0, 10)}
Extract the main political or geopolitical story from this article. Return exactly one story whose only source is the article URL below.
If the article is not about politics or geopolitics, return {"stories": []}.

Article URL: ${url}
Article title: ${meta.title}
Publisher: ${meta.publisher}
Published: ${meta.publishedAt}

Article text (truncated):
"""
${body}
"""

Existing stories in the user's map (for duplicateOf and links):
${existingContext(model)}

Respond with JSON in exactly this shape:
${CANDIDATE_SCHEMA}`;

  const res = await callClaude({ system: SYSTEM, prompt, maxTokens: 3000 });
  const json = extractJson(res.text);
  if (!json?.stories) throw new ModelError('Claude did not return a story for that page.', 502);
  for (const s of json.stories) s.sources = [ref];
  return { stories: json.stories, retrieved, ai: 'anthropic', model: res.model };
}

function pageMeta(html, url) {
  const m = (re) => decodeEntities(html.match(re)?.[1] ?? '').trim();
  return {
    title: m(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)/i) || m(/<title[^>]*>([^<]*)/i),
    publisher: m(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']*)/i) || hostOf(url),
    publishedAt: m(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']*)/i),
    description: m(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']*)/i),
  };
}

// ---------------------------------------------------------------------------- normalization

function finalize(model, stories, { mode, query, retrieved, ai, model: aiModel }) {
  const byTitle = new Map(model.stories.map((s) => [s.title.toLowerCase(), s.id]));
  const now = new Date().toISOString();

  return (Array.isArray(stories) ? stories : [])
    .filter((s) => s && String(s.title ?? '').trim())
    .map((s) => {
      const refs = (Array.isArray(s.sources) ? s.sources : [])
        .filter((r) => r?.url && /^https?:\/\//i.test(r.url))
        .map((r) => {
          const hit = retrieved?.get(normalizeUrl(r.url));
          return {
            url: r.url,
            title: String(r.title || hit?.title || r.url),
            publisher: String(r.publisher || hit?.publisher || hostOf(r.url)),
            publishedAt: String(r.publishedAt || hit?.publishedAt || hit?.pageAge || ''),
            verified: Boolean(hit),
          };
        });

      let duplicateOf = s.duplicateOf && model.has(String(s.duplicateOf)) ? String(s.duplicateOf) : null;
      duplicateOf ??= byTitle.get(String(s.title).trim().toLowerCase()) ?? null;

      const proposedLinks = (Array.isArray(s.links) ? s.links : [])
        .filter((l) => l?.storyId && model.has(String(l.storyId)) && String(l.storyId) !== duplicateOf)
        .map((l) => ({
          storyId: String(l.storyId),
          storyTitle: model.getStory(String(l.storyId)).title,
          influenceToExisting: clampN(l.influenceToExisting, -1, 1),
          influenceFromExisting: clampN(l.influenceFromExisting, -1, 1),
          affinity: clampN(l.affinity, 0, 1),
          rationale: String(l.rationale ?? '').slice(0, 600),
        }));

      return {
        id: globalThis.crypto.randomUUID(),
        title: String(s.title).trim().slice(0, 200),
        summary: String(s.summary ?? '').slice(0, 2000),
        region: String(s.region ?? '').slice(0, 80),
        tags: Array.isArray(s.tags) ? s.tags.map(String).slice(0, 12) : [],
        date: String(s.date ?? '').slice(0, 30),
        references: refs,
        duplicateOf,
        proposedLinks,
        origin: { mode, query, ai, model: aiModel ?? null },
        createdAt: now,
      };
    });
}

// ---------------------------------------------------------------------------- fetching helpers

/** Fetch text from a public http(s) URL. Refuses private/loopback addresses (SSRF guard). */
export async function safeFetchText(url, typeRe) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new ModelError('Only http(s) URLs are allowed');
  await assertPublicHost(u.hostname);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(u, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8' }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new ModelError(`Fetch failed (${res.status}) for ${url}`, 502);
    if (res.url && res.url !== u.toString()) await assertPublicHost(new URL(res.url).hostname);
    const type = res.headers.get('content-type') ?? '';
    if (typeRe && type && !typeRe.test(type)) throw new ModelError(`Unexpected content type "${type}" for ${url}`, 415);
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_PAGE_BYTES) throw new ModelError(`Page too large: ${url}`, 413);
    return new TextDecoder().decode(buf);
  } catch (err) {
    if (err.name === 'AbortError') throw new ModelError(`Timed out fetching ${url}`, 504);
    if (err instanceof ModelError) throw err;
    throw new ModelError(`Could not fetch ${url}: ${err.message}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

async function assertPublicHost(hostname) {
  if (process.env.ALLOW_PRIVATE_FETCH === 'true') return;
  const host = hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ModelError('Refusing to fetch a local address', 400);
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new ModelError(`Could not resolve ${host}`, 502);
  if (addrs.some(({ address }) => isPrivateIp(address))) throw new ModelError('Refusing to fetch a private network address', 400);
}

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

// ---------------------------------------------------------------------------- small utils

function stripHtml(s) {
  return decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const toDate = (s) => {
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
};

const clampN = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
};

function mockSearch(query) {
  return {
    ai: 'mock',
    model: 'mock',
    retrieved: new Map(),
    stories: [
      {
        title: `[MOCK] Developments related to ${query}`,
        summary: 'Mock candidate for offline UI development. Set ANTHROPIC_API_KEY to search the web for real stories.',
        region: 'Global',
        tags: ['mock', ...query.toLowerCase().split(/\s+/).slice(0, 3)],
        date: new Date().toISOString().slice(0, 10),
        sources: [{ url: 'https://example.com/mock-article', title: 'Mock article (not a real source)', publisher: 'example.com' }],
      },
    ],
  };
}
