import { ModelError } from '../src/model/DualMatrix.js';

const API_URL = 'https://api.anthropic.com/v1/messages';

export const config = () => ({
  apiKey: process.env.ANTHROPIC_API_KEY || '',
  model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  webSearchTool: process.env.ANTHROPIC_WEB_SEARCH_TOOL || 'web_search_20250305',
  allowedDomains: (process.env.NEWS_ALLOWED_DOMAINS || '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean),
});

/** 'mock' (offline, canned output), 'anthropic' (real API) or 'off' (no key). */
export function aiMode() {
  if (process.env.AI_PROVIDER === 'mock') return 'mock';
  return config().apiKey ? 'anthropic' : 'off';
}

export function requireAI() {
  const mode = aiMode();
  if (mode === 'off') {
    throw new ModelError('AI is not configured. Set ANTHROPIC_API_KEY in .env (or AI_PROVIDER=mock for offline dev).', 503);
  }
  return mode;
}

export function webSearchTool({ maxUses = 5 } = {}) {
  const { webSearchTool, allowedDomains } = config();
  const tool = { type: webSearchTool, name: 'web_search', max_uses: maxUses };
  if (allowedDomains.length) tool.allowed_domains = allowedDomains;
  return tool;
}

/**
 * Call the Messages API. Handles `pause_turn` (long server-tool turns) by sending the
 * paused assistant turn back unchanged. Returns the joined text plus every web search
 * result and citation seen, so callers can verify the URLs the model reports.
 */
export async function callClaude({ system, prompt, tools, maxTokens = 3000, maxContinuations = 4 }) {
  const { apiKey, model } = config();
  const messages = [{ role: 'user', content: prompt }];
  const searchResults = new Map(); // url -> { url, title, pageAge }
  const citations = [];
  let finalText = '';

  for (let round = 0; round <= maxContinuations; round++) {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, ...(tools?.length ? { tools } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || res.statusText;
      throw new ModelError(`Claude API error (${res.status}): ${msg}`, 502);
    }

    for (const block of data.content ?? []) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const r of block.content) {
          if (r.type === 'web_search_result' && r.url) {
            searchResults.set(normalizeUrl(r.url), { url: r.url, title: r.title, pageAge: r.page_age });
          }
        }
      }
      if (block.type === 'text') {
        finalText += block.text;
        for (const c of block.citations ?? []) {
          if (c.url) citations.push({ url: c.url, title: c.title, citedText: c.cited_text });
        }
      }
    }

    if (data.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: data.content });
      continue;
    }
    if (data.stop_reason === 'max_tokens') {
      throw new ModelError('Claude ran out of output tokens; try a narrower request.', 502);
    }
    break;
  }

  return { text: finalText, searchResults, citations, model };
}

/** Pull the last JSON object out of a model reply (handles ```json fences and prose around it). */
export function extractJson(text) {
  if (!text) return null;
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = [...fenced.reverse(), text];
  for (const c of candidates) {
    const start = c.indexOf('{');
    const end = c.lastIndexOf('}');
    if (start === -1 || end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1));
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Canonical form for comparing URLs: no hash, no tracking params, no trailing slash. */
export function normalizeUrl(u) {
  try {
    const url = new URL(u);
    url.hash = '';
    for (const p of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|ref$|cmpid)/i.test(p)) url.searchParams.delete(p);
    }
    url.hostname = url.hostname.replace(/^www\./, '');
    return url.toString().replace(/\/$/, '');
  } catch {
    return String(u);
  }
}
