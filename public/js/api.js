async function req(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    location.href = '/login.html';
    throw new Error('Signed out');
  }
  if (!res.ok) {
    const err = new Error(data.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const q = (o) => new URLSearchParams(o).toString();
const enc = encodeURIComponent;

export const api = {
  status: () => req('GET', '/api/status'),
  me: () => req('GET', '/api/me'),
  logout: () => req('POST', '/api/auth/logout'),
  checkout: () => req('POST', '/api/billing/checkout'),
  billingPortal: () => req('POST', '/api/billing/portal'),

  graph: () => req('GET', '/api/graph'),

  createStory: (s) => req('POST', '/api/stories', s),
  updateStory: (id, s) => req('PUT', `/api/stories/${enc(id)}`, s),
  deleteStory: (id) => req('DELETE', `/api/stories/${enc(id)}`),

  saveLink: (link) => req('PUT', '/api/links', link),
  deleteLink: (source, target) => req('DELETE', `/api/links?${q({ source, target })}`),

  ripple: (id, hops = 3) => req('GET', `/api/ripple/${enc(id)}?${q({ hops })}`),
  suggestions: () => req('GET', '/api/suggestions'),
  ask: (body) => req('POST', '/api/ask', body),
  marketBrief: (body) => req('POST', '/api/market-brief', body),
  briefs: (key, limit = 5) => req('GET', `/api/briefs?${q({ key, limit })}`),

  ingest: (body) => req('POST', '/api/ingest', body),
  inbox: () => req('GET', '/api/inbox'),
  acceptCandidate: (id, body) => req('POST', `/api/inbox/${enc(id)}/accept`, body),
  rejectCandidate: (id) => req('DELETE', `/api/inbox/${enc(id)}`),
  clearInbox: () => req('DELETE', '/api/inbox'),
};
