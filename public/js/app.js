import { api } from './api.js';
import { createGraph, esc } from './graph.js';
import { renderMatrices } from './matrixView.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const fmt = (v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2));

const state = {
  graph: { stories: [], edges: [], centrality: {}, matrices: { influence: [], affinity: [] } },
  inbox: [],
  status: { ai: 'off', feeds: [] },
  sel: { node: null, edge: null }, // edge = [a, b]
  view: 'graph',
  account: null, // { user, plan, usage, subscription, canManageBilling }
  edgePane: 'outcomes', // which tab the edge inspector shows: outcomes | markets
  briefs: new Map(), // `${kind}:${key}` -> latest saved AI result (outcomes or market)
};

const edgeKey = (a, b) => `edge:${pairKey(a, b)}`;
const briefId = (kind, key) => `${kind}:${key}`;

const storyById = (id) => state.graph.stories.find((s) => s.id === id);

// ------------------------------------------------------------------ toast
let toastTimer;
function toast(msg, kind = 'info') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), kind === 'error' ? 7000 : 3000);
}
const guard = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (err) {
    toast(err.message, err.status === 402 ? 'upgrade' : 'error');
    if (err.status === 402) refreshAccount();
    console.error(err);
  }
};

// ------------------------------------------------------------------ graph
const graph = createGraph($('#graph'), {
  onNodeClick: (id, e) => {
    if (e.shiftKey && state.sel.node && state.sel.node !== id) {
      setLinkForm(state.sel.node, id);
      select({ edge: [state.sel.node, id] });
      toast('Pair loaded into the link editor');
    } else select({ node: id });
  },
  onEdgeClick: (a, b) => select({ edge: [a, b] }),
  onBackgroundClick: () => select({}),
});

function setGraph(g) {
  state.graph = g;
  if (state.sel.node && !storyById(state.sel.node)) state.sel = { node: null, edge: null };
  if (state.sel.edge && !state.sel.edge.every(storyById)) state.sel = { node: null, edge: null };
  graph.update(g);
  graph.select({ node: state.sel.node, edge: state.sel.edge && pairKey(...state.sel.edge) });
  renderStoryList();
  renderLinkSelects();
  renderInspector();
  setBadge(g.inboxCount ?? state.inbox.length);
  if (state.view === 'matrix') renderMatrices($('#matrices'), g, openPair);
}

function select(sel) {
  state.sel = { node: sel.node ?? null, edge: sel.edge ?? null };
  graph.select({ node: state.sel.node, edge: state.sel.edge && pairKey(...state.sel.edge) });
  if (state.sel.edge) setLinkForm(...state.sel.edge);
  renderStoryList();
  renderInspector();
}

function openPair(a, b) {
  switchView('graph');
  select({ edge: [a, b] });
}

// ------------------------------------------------------------------ views
function switchView(view) {
  state.view = view;
  $$('.view-tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.stage .view').forEach((v) => (v.hidden = v.dataset.view !== view));
  if (view === 'matrix') renderMatrices($('#matrices'), state.graph, openPair);
}
$$('.view-tabs .tab').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
$('#fitBtn').addEventListener('click', () => graph.fit());

$$('.side-tab').forEach((b) =>
  b.addEventListener('click', () => {
    $$('.side-tab').forEach((x) => x.classList.toggle('active', x === b));
    $$('.side-pane').forEach((p) => (p.hidden = p.dataset.pane !== b.dataset.side));
  }),
);

// ------------------------------------------------------------------ stories CRUD
const storyForm = $('#storyForm');

function renderStoryList() {
  const f = $('#storyFilter').value.trim().toLowerCase();
  const items = state.graph.stories
    .filter((s) => !f || `${s.title} ${s.region} ${s.tags.join(' ')}`.toLowerCase().includes(f))
    .sort((a, b) => (state.graph.centrality[b.id] ?? 0) - (state.graph.centrality[a.id] ?? 0));
  $('#storyList').innerHTML =
    items
      .map(
        (s) => `<li class="${s.id === state.sel.node ? 'active' : ''}" data-id="${esc(s.id)}">
        <div class="li-main"><div class="li-title">${esc(s.title)}</div>
          <div class="li-meta">${esc(s.region || '—')}${s.tags.length ? ` · ${esc(s.tags.slice(0, 3).join(', '))}` : ''}${s.references?.length ? ` · ${s.references.length} ref${s.references.length > 1 ? 's' : ''}` : ''}</div></div>
        <div class="li-actions"><button class="icon" data-act="edit" title="Edit">✎</button><button class="icon" data-act="del" title="Delete">✕</button></div>
      </li>`,
      )
      .join('') || '<li class="empty muted">No stories match.</li>';
}

$('#storyFilter').addEventListener('input', renderStoryList);

$('#storyList').addEventListener(
  'click',
  guard(async (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const id = li.dataset.id;
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'edit') return editStory(id);
    if (act === 'del') return deleteStory(id);
    select({ node: id });
  }),
);

function editStory(id) {
  const s = storyById(id);
  storyForm.id.value = s.id;
  storyForm.title.value = s.title;
  storyForm.region.value = s.region;
  storyForm.date.value = /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : '';
  storyForm.tags.value = s.tags.join(', ');
  storyForm.summary.value = s.summary;
  $('#storyFormTitle').textContent = 'Edit story';
  $('#storySubmit').textContent = 'Save changes';
  $('#storyCancel').hidden = false;
  $('.side-tab[data-side="stories"]').click();
  storyForm.title.focus();
}

function resetStoryForm() {
  storyForm.reset();
  storyForm.id.value = '';
  $('#storyFormTitle').textContent = 'Add story';
  $('#storySubmit').textContent = 'Add story';
  $('#storyCancel').hidden = true;
}
$('#storyCancel').addEventListener('click', resetStoryForm);

async function deleteStory(id) {
  const s = storyById(id);
  if (!confirm(`Delete "${s.title}" and all its links?`)) return;
  const { graph: g } = await api.deleteStory(id);
  setGraph(g);
  toast('Story deleted');
}

storyForm.addEventListener(
  'submit',
  guard(async (e) => {
    e.preventDefault();
    const fd = new FormData(storyForm);
    const body = { title: fd.get('title'), region: fd.get('region'), date: fd.get('date'), tags: fd.get('tags'), summary: fd.get('summary') };
    const id = fd.get('id');
    const { result, graph: g } = id ? await api.updateStory(id, body) : await api.createStory(body);
    resetStoryForm();
    setGraph(g);
    select({ node: result.id });
    toast(id ? 'Story updated' : 'Story added');
  }),
);

// ------------------------------------------------------------------ link editor
const linkForm = $('#linkForm');

function renderLinkSelects() {
  const opts = state.graph.stories
    .slice()
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`)
    .join('');
  for (const name of ['source', 'target']) {
    const sel = linkForm[name];
    const prev = sel.value;
    sel.innerHTML = `<option value="">— choose —</option>${opts}`;
    if (storyById(prev)) sel.value = prev;
  }
}

function currentLink(a, b) {
  const e = state.graph.edges.find((x) => pairKey(x.source, x.target) === pairKey(a, b));
  if (!e) return { influenceAB: 0, influenceBA: 0, affinity: 0, note: '' };
  // edges are stored i<j; flip if the form has them the other way round
  return e.source === a ? e : { ...e, influenceAB: e.influenceBA, influenceBA: e.influenceAB };
}

function setLinkForm(a, b) {
  linkForm.source.value = a;
  linkForm.target.value = b;
  loadLinkValues();
}

function loadLinkValues() {
  const a = linkForm.source.value;
  const b = linkForm.target.value;
  const l = a && b && a !== b ? currentLink(a, b) : { influenceAB: 0, influenceBA: 0, affinity: 0, note: '' };
  linkForm.influenceAB.value = l.influenceAB;
  linkForm.influenceBA.value = l.influenceBA;
  linkForm.affinity.value = l.affinity;
  linkForm.note.value = l.note ?? '';
  syncOutputs();
}

function syncOutputs() {
  linkForm.abOut.value = fmt(Number(linkForm.influenceAB.value));
  linkForm.baOut.value = fmt(Number(linkForm.influenceBA.value));
  linkForm.affOut.value = Number(linkForm.affinity.value).toFixed(2);
}

linkForm.source.addEventListener('change', loadLinkValues);
linkForm.target.addEventListener('change', loadLinkValues);
linkForm.addEventListener('input', (e) => e.target.type === 'range' && syncOutputs());

linkForm.addEventListener(
  'submit',
  guard(async (e) => {
    e.preventDefault();
    const a = linkForm.source.value;
    const b = linkForm.target.value;
    if (!a || !b || a === b) throw new Error('Choose two different stories');
    const { graph: g } = await api.saveLink({
      source: a,
      target: b,
      influenceAB: Number(linkForm.influenceAB.value),
      influenceBA: Number(linkForm.influenceBA.value),
      affinity: Number(linkForm.affinity.value),
      note: linkForm.note.value,
    });
    setGraph(g);
    select({ edge: [a, b] });
    toast('Link saved');
  }),
);

$('#linkDelete').addEventListener(
  'click',
  guard(async () => {
    const a = linkForm.source.value;
    const b = linkForm.target.value;
    if (!a || !b) return;
    const { graph: g } = await api.deleteLink(a, b);
    setGraph(g);
    loadLinkValues();
    select({});
    toast('Link removed');
  }),
);

$('#suggestBtn').addEventListener(
  'click',
  guard(async () => {
    const list = await api.suggestions();
    const el = $('#suggestions');
    if (!list.length) {
      el.innerHTML = '<p class="muted small">No unlinked pairs share enough tags/region.</p>';
      return;
    }
    el.innerHTML = `<p class="muted small">Unlinked pairs with overlapping tags/region:</p><ul class="suggest">${list
      .slice(0, 8)
      .map(
        (s, i) => `<li><span>${esc(storyById(s.source)?.title)} ↔ ${esc(storyById(s.target)?.title)}
          <small class="muted">aff ${s.affinity}${s.shared.length ? ` · ${esc(s.shared.join(', '))}` : ''}${s.sameRegion ? ' · same region' : ''}</small></span>
          <button type="button" class="small" data-i="${i}">Use</button></li>`,
      )
      .join('')}</ul>`;
    el.querySelectorAll('button[data-i]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const s = list[Number(btn.dataset.i)];
        setLinkForm(s.source, s.target);
        linkForm.affinity.value = s.affinity;
        syncOutputs();
        select({ edge: [s.source, s.target] });
      }),
    );
  }),
);

// ------------------------------------------------------------------ inspector
function refsHtml(refs = []) {
  if (!refs.length) return '';
  return `<ul class="refs">${refs
    .map(
      (r) => `<li>${r.verified ? '<span class="ok" title="URL was retrieved by the ingest">✓</span>' : '<span class="warn" title="Not confirmed against retrieved results — check before relying on it">⚠</span>'}
        <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>
        <small class="muted">${esc(r.publisher || '')}${r.publishedAt ? ` · ${esc(r.publishedAt)}` : ''}</small></li>`,
    )
    .join('')}</ul>`;
}

const aiOffAttr = () => (state.status.ai === 'off' ? 'disabled title="Set ANTHROPIC_API_KEY in .env"' : '');

/** "Ground with web search" checkbox: needs the real API and a plan that includes it. */
function webCheckHtml() {
  const plan = state.account?.plan;
  const reason = state.status.ai !== 'anthropic' ? 'Requires ANTHROPIC_API_KEY' : !plan?.webSearch ? 'Pro feature: upgrade to ground with live web search' : '';
  return `<label class="check" title="${esc(reason)}"><input type="checkbox" name="web" ${reason ? 'disabled' : ''} /> Ground with web search${plan && !plan.webSearch ? ' <span class="pro-tag">Pro</span>' : ''}</label>`;
}

function usageNote(feature) {
  const u = state.account?.usage?.[feature];
  return u ? `<small class="muted usage-note" data-feature="${feature}">${u.used} of ${u.limit} used this month</small>` : '';
}

function marketFormHtml(defaultHorizon = '3 months') {
  return `<form id="mktForm" class="form ask">
      <h4>Market brief <span class="pro-tag">Situation Room</span></h4>
      <p class="muted small">How this is likely to move equities, rates, currencies and commodities: likely outcomes, not investment advice.</p>
      <textarea name="question" rows="2" placeholder="Optional: e.g. What does this mean for European energy and airline stocks?"></textarea>
      <div class="row2">
        <label>Horizon<select name="horizon">${['2 weeks', '3 months', '12 months'].map((h) => `<option ${h === defaultHorizon ? 'selected' : ''}>${h}</option>`).join('')}</select></label>
        ${webCheckHtml()}
      </div>
      <div class="actions"><button class="primary" id="mktBtn" ${aiOffAttr()}>Brief me</button>${usageNote('market')}</div>
    </form>
    <div id="mktOut"></div>`;
}

/** Wire the market form; `target` is {storyId} or {source, target}. */
function bindMarketForm(target, key) {
  const id = briefId('market', key);
  const out = $('#mktOut');
  const show = () => {
    const cached = state.briefs.get(id);
    if (cached && out.isConnected) out.innerHTML = marketHtml(cached);
  };
  show();
  if (!state.briefs.has(id)) loadSaved('market', key).then(show);

  $('#mktForm').addEventListener(
    'submit',
    guard(async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = $('#mktBtn');
      btn.disabled = true;
      btn.textContent = f.web.checked ? 'Checking markets & briefing…' : 'Convening the room…';
      out.innerHTML = '<div class="spinner"></div>';
      try {
        const res = await api.marketBrief({ ...target, question: f.question.value, horizon: f.horizon.value, useWebSearch: f.web.checked });
        state.briefs.set(id, res);
        if (out.isConnected) out.innerHTML = marketHtml(res);
        refreshAccount();
      } catch (err) {
        if (out.isConnected) out.innerHTML = '';
        throw err;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Brief me';
      }
    }),
  );
}

/** Fetch the latest saved analysis of a kind for a story/edge into the cache (once). */
async function loadSaved(kind, key) {
  try {
    const list = await api.briefs(key, 5);
    for (const b of list) {
      const id = briefId(b.kind, key);
      if (!state.briefs.has(id)) state.briefs.set(id, b);
    }
    if (!state.briefs.has(briefId(kind, key))) state.briefs.set(briefId(kind, key), null);
  } catch (err) {
    console.error(err);
  }
}

function renderInspector() {
  const el = $('#inspector');
  const { node, edge } = state.sel;

  if (node) {
    const s = storyById(node);
    const neighbours = state.graph.edges
      .filter((e) => e.source === node || e.target === node)
      .map((e) => {
        const other = e.source === node ? e.target : e.source;
        const out = e.source === node ? e.influenceAB : e.influenceBA;
        const inn = e.source === node ? e.influenceBA : e.influenceAB;
        return { other, out, inn, aff: e.affinity };
      });
    el.innerHTML = `<div class="card">
      <div class="eyebrow">Story</div>
      <h2>${esc(s.title)}</h2>
      <div class="meta">${esc(s.region || '—')}${s.date ? ` · ${esc(s.date)}` : ''}</div>
      ${s.tags.length ? `<div class="tags">${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      ${s.summary ? `<p>${esc(s.summary)}</p>` : ''}
      ${s.references?.length ? `<h4>References</h4>${refsHtml(s.references)}` : ''}
      <h4>Connections (${neighbours.length})</h4>
      <ul class="conn">${
        neighbours
          .map(
            (n) => `<li data-edge="${esc(n.other)}"><span>${esc(storyById(n.other)?.title)}</span>
              <small class="muted">out ${fmt(n.out)} · in ${fmt(n.inn)} · aff ${n.aff.toFixed(2)}</small></li>`,
          )
          .join('') || '<li class="muted">None yet — shift-click another node to link.</li>'
      }</ul>
      <h4>Ripple effect <select id="hops"><option>1</option><option>2</option><option selected>3</option><option>4</option></select> hops</h4>
      <p class="muted small">How a push on this story propagates through the influence matrix (Σ decayed Aᵏ).</p>
      <ul id="ripple" class="ripple"></ul>
      <div class="actions"><button class="ghost" id="inspEdit">Edit</button><button class="ghost danger" id="inspDel">Delete</button></div>
      ${marketFormHtml()}
    </div>`;
    el.querySelectorAll('li[data-edge]').forEach((li) => li.addEventListener('click', () => select({ edge: [node, li.dataset.edge] })));
    $('#inspEdit').addEventListener('click', () => editStory(node));
    $('#inspDel').addEventListener('click', guard(() => deleteStory(node)));
    const loadRipple = guard(async () => {
      const list = await api.ripple(node, $('#hops').value);
      graph.setRipple(list);
      const max = Math.max(0.0001, ...list.map((r) => Math.abs(r.score)));
      $('#ripple').innerHTML =
        list
          .slice(0, 8)
          .map(
            (r) => `<li><span>${esc(r.title)}</span><span class="bar ${r.score > 0 ? 'pos' : 'neg'}" style="--w:${(Math.abs(r.score) / max) * 100}%"></span><small>${fmt(r.score)}</small></li>`,
          )
          .join('') || '<li class="muted">No downstream influence.</li>';
    });
    $('#hops').addEventListener('change', loadRipple);
    loadRipple();
    bindMarketForm({ storyId: node }, `story:${node}`);
    return;
  }

  graph.setRipple(null);

  if (edge) {
    const [a, b] = edge;
    const A = storyById(a);
    const B = storyById(b);
    const l = currentLink(a, b);
    const key = edgeKey(a, b);
    const pane = state.edgePane;
    el.innerHTML = `<div class="card">
      <div class="eyebrow">Edge</div>
      <h2 class="edge-title"><span>${esc(A.title)}</span><span class="arrow">↔</span><span>${esc(B.title)}</span></h2>
      <div class="edge-vals">
        <div><small>A → B</small><b class="${l.influenceAB >= 0 ? 'pos' : 'neg'}">${fmt(l.influenceAB)}</b></div>
        <div><small>B → A</small><b class="${l.influenceBA >= 0 ? 'pos' : 'neg'}">${fmt(l.influenceBA)}</b></div>
        <div><small>Affinity</small><b class="aff">${l.affinity.toFixed(2)}</b></div>
      </div>
      ${l.note ? `<p class="note">${esc(l.note)}</p>` : ''}
      <nav class="side-tabs pane-tabs">
        <button type="button" class="side-tab ${pane === 'outcomes' ? 'active' : ''}" data-pane="outcomes">Possible outcomes</button>
        <button type="button" class="side-tab ${pane === 'markets' ? 'active' : ''}" data-pane="markets">Markets</button>
      </nav>
      <div data-edge-pane="outcomes" ${pane === 'outcomes' ? '' : 'hidden'}>
        <form id="askForm" class="form ask">
          <h4>Ask AI: possible outcomes</h4>
          <textarea name="question" rows="2" placeholder="Optional: what do you want to know? e.g. What happens if a ceasefire holds?"></textarea>
          <div class="row2">
            <label>Horizon<select name="horizon"><option>3 months</option><option selected>12 months</option><option>3 years</option><option>10 years</option></select></label>
            ${webCheckHtml()}
          </div>
          <div class="actions"><button class="primary" id="askBtn" ${aiOffAttr()}>Ask AI</button>${usageNote('ai')}</div>
        </form>
        <div id="aiOut">${state.status.ai === 'off' ? '<p class="muted small">AI is off. Add ANTHROPIC_API_KEY to .env (or AI_PROVIDER=mock) and restart.</p>' : ''}</div>
      </div>
      <div data-edge-pane="markets" ${pane === 'markets' ? '' : 'hidden'}>${marketFormHtml()}</div>
    </div>`;

    el.querySelectorAll('.pane-tabs [data-pane]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.edgePane = btn.dataset.pane;
        el.querySelectorAll('.pane-tabs [data-pane]').forEach((x) => x.classList.toggle('active', x === btn));
        el.querySelectorAll('[data-edge-pane]').forEach((p) => (p.hidden = p.dataset.edgePane !== state.edgePane));
      }),
    );

    const outcomesId = briefId('outcomes', key);
    const showOutcomes = () => {
      const cached = state.briefs.get(outcomesId);
      if (cached && $('#aiOut')?.isConnected) $('#aiOut').innerHTML = aiHtml(cached);
    };
    showOutcomes();
    if (!state.briefs.has(outcomesId)) loadSaved('outcomes', key).then(showOutcomes);

    $('#askForm').addEventListener(
      'submit',
      guard(async (e) => {
        e.preventDefault();
        const f = e.target;
        const btn = $('#askBtn');
        const out = $('#aiOut');
        btn.disabled = true;
        btn.textContent = f.web.checked ? 'Searching & thinking…' : 'Thinking…';
        out.innerHTML = '<div class="spinner"></div>';
        try {
          const res = await api.ask({ source: a, target: b, question: f.question.value, horizon: f.horizon.value, useWebSearch: f.web.checked });
          state.briefs.set(outcomesId, res);
          if (out.isConnected) out.innerHTML = aiHtml(res);
          refreshAccount();
        } catch (err) {
          if (out.isConnected) out.innerHTML = '';
          throw err;
        } finally {
          btn.disabled = false;
          btn.textContent = 'Ask AI';
        }
      }),
    );
    bindMarketForm({ source: a, target: b }, key);
    return;
  }

  const { stories, edges } = state.graph;
  el.innerHTML = `<div class="card intro">
    <div class="eyebrow">Overview</div>
    <h2>${stories.length} stories · ${edges.length} connections</h2>
    <p class="muted">Select a story to see its connections, ripple effect and a <b>market brief</b>, or an edge to ask AI about possible outcomes. Use <b>Ingest</b> to pull in news with references.</p>
  </div>`;
}

const listHtml = (xs) => (Array.isArray(xs) && xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
const stamp = (res) => `<small class="muted">${esc(res.model)} · ${new Date(res.generatedAt).toLocaleString()}</small>`;

function aiHtml(res) {
  const a = res.analysis;
  const src = res.sources?.length ? `<h4>Sources</h4>${refsHtml(res.sources)}` : '';
  if (!a) return `<div class="ai"><p class="muted small">Unstructured reply:</p><pre>${esc(res.raw)}</pre>${src}</div>`;
  return `<div class="ai">
    <div class="disclaimer">Speculative scenarios generated by ${esc(res.model)} — not predictions.</div>
    <h3>${esc(a.headline)}</h3>
    ${a.mechanism ? `<p>${esc(a.mechanism)}</p>` : ''}
    ${(a.scenarios ?? [])
      .map(
        (s) => `<div class="scenario"><div class="sc-head"><b>${esc(s.name)}</b><span class="lk ${esc(s.likelihood)}">${esc(s.likelihood)}</span></div>
          <p>${esc(s.narrative)}</p>${s.signposts?.length ? `<small class="muted">Signposts:</small>${listHtml(s.signposts)}` : ''}</div>`,
      )
      .join('')}
    ${a.secondOrderEffects?.length ? `<h4>Second-order effects</h4>${listHtml(a.secondOrderEffects)}` : ''}
    ${a.watchIndicators?.length ? `<h4>Watch</h4>${listHtml(a.watchIndicators)}` : ''}
    <p class="small"><b>Confidence:</b> ${esc(a.confidence)}${a.caveats ? ` — ${esc(a.caveats)}` : ''}</p>
    ${src}
    ${stamp(res)}
  </div>`;
}

const DIR = { up: ['▲', 'Up'], down: ['▼', 'Down'], volatile: ['↕', 'Volatile'], flat: ['→', 'Flat'] };

function marketHtml(res) {
  const b = res.brief;
  const src = res.sources?.length ? `<h4>Sources</h4>${refsHtml(res.sources)}` : '';
  const disclaimer = `<div class="disclaimer">${esc(res.disclaimer || 'Not investment advice.')}</div>`;
  if (!b) return `<div class="ai">${disclaimer}<p class="muted small">Unstructured reply:</p><pre>${esc(res.raw)}</pre>${src}</div>`;
  const impacts = (b.impacts ?? [])
    .map((i) => {
      const [icon, word] = DIR[i.direction] ?? ['•', i.direction];
      return `<li><div class="imp-head"><span class="dir ${esc(i.direction)}" title="${esc(word)}" aria-label="${esc(word)}">${icon}</span><b>${esc(i.asset)}</b></div>
        <div class="imp-meta"><span class="chip">${esc(i.assetClass)}</span><span class="chip">${esc(i.magnitude)} move</span><span class="lk ${esc(i.likelihood)}">${esc(i.likelihood)}</span><span class="chip">${esc(i.horizon)}</span></div>
        ${i.rationale ? `<small class="muted">${esc(i.rationale)}</small>` : ''}</li>`;
    })
    .join('');
  const ex = b.exposure ?? {};
  return `<div class="ai mkt">
    ${disclaimer}
    <div class="bluf"><div class="bluf-head"><span class="eyebrow">Bottom line up front · ${esc(res.horizon || '')}</span>${b.marketRegime ? `<span class="regime ${esc(b.marketRegime)}">${esc(b.marketRegime)}</span>` : ''}</div>
      <h3>${esc(b.bluf)}</h3></div>
    ${b.theRoom?.length ? `<h4>The room</h4><div class="room">${b.theRoom.map((r) => `<blockquote><span class="advisor">${esc(r.advisor)}</span>${esc(r.view)}</blockquote>`).join('')}</div>` : ''}
    ${impacts ? `<h4>Likely market impact</h4><ul class="impacts">${impacts}</ul>` : ''}
    ${ex.tailwinds?.length || ex.headwinds?.length ? `<div class="exposure"><div><h4 class="up">Tailwinds</h4>${listHtml(ex.tailwinds)}</div><div><h4 class="down">Headwinds</h4>${listHtml(ex.headwinds)}</div></div>` : ''}
    ${b.transmission?.length ? `<h4>How it reaches markets</h4>${listHtml(b.transmission)}` : ''}
    ${(b.scenarios ?? [])
      .map(
        (s) => `<div class="scenario"><div class="sc-head"><b>${esc(s.name)}</b><span class="lk ${esc(s.likelihood)}">${esc(s.likelihood)}</span></div>
          <p>${esc(s.marketPath)}</p>${s.signposts?.length ? `<small class="muted">Signposts:</small>${listHtml(s.signposts)}` : ''}</div>`,
      )
      .join('')}
    ${b.analogues?.length ? `<h4>Historical analogues</h4><ul class="analogues">${b.analogues.map((x) => `<li><b>${esc(x.event)}</b> <small class="muted">${esc(x.year)}</small><br>${esc(x.marketReaction)}${x.fit ? `<br><small class="muted">${esc(x.fit)}</small>` : ''}</li>`).join('')}</ul>` : ''}
    ${b.watchList?.length ? `<h4>Watch list</h4>${listHtml(b.watchList)}` : ''}
    ${b.whatWouldChangeTheCall ? `<p class="small"><b>What would change the call:</b> ${esc(b.whatWouldChangeTheCall)}</p>` : ''}
    <p class="small"><b>Confidence:</b> ${esc(b.confidence)}</p>
    ${src}
    ${stamp(res)}
  </div>`;
}

// ------------------------------------------------------------------ ingest
const ingestForm = $('#ingestForm');

function syncIngestMode() {
  const mode = ingestForm.mode.value;
  $$('[data-for]', ingestForm).forEach((el) => (el.hidden = !el.dataset.for.split(' ').includes(mode)));
  const hints = {
    search: state.account && !state.account.plan.webSearch
      ? 'AI web search ingest is a Pro feature. RSS feeds and article URLs work on every plan.'
      : state.status.ai === 'anthropic'
      ? 'Claude searches the web and returns stories with source links. Links not found in the actual search results are flagged ⚠. Takes ~20–60s.'
      : state.status.ai === 'mock' ? 'Mock mode: returns a canned candidate.' : 'Needs ANTHROPIC_API_KEY.',
    feeds: state.status.ai === 'anthropic'
      ? 'Reads the RSS feeds below; Claude groups headlines into stories and proposes links. References are the feed articles.'
      : 'Reads the RSS feeds below. Without AI each headline becomes its own candidate.',
    url: state.status.ai === 'anthropic' ? 'Fetches one article and has Claude extract the story.' : 'Fetches one article and uses its title/description.',
  };
  $('#ingestHint').textContent = hints[mode];
}
ingestForm.addEventListener('change', (e) => e.target.name === 'mode' && syncIngestMode());

function renderFeeds() {
  $('#feedList').innerHTML = state.status.feeds.length
    ? state.status.feeds
        .map((f) => `<label class="check"><input type="checkbox" name="feed" value="${esc(f)}" checked /> ${esc(new URL(f).hostname.replace(/^www\.|^feeds?\.|^rss\./g, ''))}</label>`)
        .join('')
    : '<small class="muted">No feeds — edit data/feeds.json</small>';
}

ingestForm.addEventListener(
  'submit',
  guard(async (e) => {
    e.preventDefault();
    const mode = ingestForm.mode.value;
    const body = {
      mode,
      query: ingestForm.query.value,
      url: ingestForm.url.value,
      limit: Number(ingestForm.limit.value),
      feeds: $$('input[name="feed"]:checked', ingestForm).map((i) => i.value),
    };
    const btn = $('#ingestBtn');
    const note = $('#ingestNote');
    note.hidden = true;
    btn.disabled = true;
    btn.textContent = mode === 'search' ? 'Searching the web…' : 'Ingesting…';
    try {
      const { added, inbox, note: why } = await api.ingest(body);
      state.inbox = inbox;
      renderInbox();
      if (why) {
        // Nothing matched: say why and keep it on screen (a toast is too easy to miss).
        note.textContent = why;
        note.hidden = false;
      }
      toast(added ? `${added} candidate${added > 1 ? 's' : ''} added to the inbox` : why ? 'No matching headlines' : 'Nothing new found');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Run ingest';
    }
  }),
);

function setBadge(n) {
  const b = $('#inboxBadge');
  b.hidden = !n;
  b.textContent = n;
}

function renderInbox() {
  setBadge(state.inbox.length);
  const el = $('#inbox');
  if (!state.inbox.length) {
    el.innerHTML = '<p class="muted small">Inbox is empty. Run an ingest to pull in candidate stories.</p>';
    return;
  }
  el.innerHTML = state.inbox
    .map((c) => {
      const dup = c.duplicateOf && storyById(c.duplicateOf);
      return `<div class="card cand" data-id="${esc(c.id)}">
        <input class="cand-title" value="${esc(c.title)}" maxlength="200" />
        <div class="meta">${esc(c.region || '—')}${c.date ? ` · ${esc(c.date)}` : ''} · <span class="muted">${esc(c.origin.mode)}${c.origin.query ? `: ${esc(c.origin.query)}` : ''}</span></div>
        ${c.tags.length ? `<div class="tags">${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
        ${c.summary ? `<p class="small">${esc(c.summary)}</p>` : ''}
        ${c.references.length ? refsHtml(c.references) : '<p class="warn small">No references.</p>'}
        ${dup ? `<p class="dup">Looks like an existing story: <b>${esc(dup.title)}</b></p>` : ''}
        ${
          c.proposedLinks.length
            ? `<div class="plinks"><small class="muted">Proposed links:</small>${c.proposedLinks
                .map(
                  (l, i) => `<label class="check plink"><input type="checkbox" data-link="${i}" checked />
                  <span><b>${esc(l.storyTitle)}</b> <small class="muted">→ ${fmt(l.influenceToExisting)} · ← ${fmt(l.influenceFromExisting)} · aff ${l.affinity.toFixed(2)}</small><br><small>${esc(l.rationale)}</small></span></label>`,
                )
                .join('')}</div>`
            : ''
        }
        <div class="actions">
          <button class="primary small" data-act="accept">${dup ? 'Add as new' : 'Accept'}</button>
          ${dup ? '<button class="small" data-act="merge">Merge refs into existing</button>' : ''}
          <button class="ghost small" data-act="reject">Reject</button>
        </div>
      </div>`;
    })
    .join('');
}

$('#inbox').addEventListener(
  'click',
  guard(async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.cand');
    const id = card.dataset.id;
    const cand = state.inbox.find((c) => c.id === id);
    if (btn.dataset.act === 'reject') {
      state.inbox = (await api.rejectCandidate(id)).inbox;
      renderInbox();
      return;
    }
    const linkIndexes = $$('input[data-link]:checked', card).map((i) => Number(i.dataset.link));
    const body = { linkIndexes, edits: { title: $('.cand-title', card).value } };
    if (btn.dataset.act === 'merge') body.mergeInto = cand.duplicateOf;
    btn.disabled = true;
    const res = await api.acceptCandidate(id, body);
    state.inbox = res.inbox;
    renderInbox();
    setGraph(res.graph);
    select({ node: res.result.id });
    toast(body.mergeInto ? 'References merged' : 'Story added to the map');
  }),
);

$('#clearInbox').addEventListener(
  'click',
  guard(async () => {
    if (!state.inbox.length || !confirm('Discard all inbox candidates?')) return;
    state.inbox = (await api.clearInbox()).inbox;
    renderInbox();
  }),
);

// ------------------------------------------------------------------ account & billing
function renderAccount() {
  const acc = state.account;
  if (!acc) return;
  const { plan, usage, subscription } = acc;
  const pill = $('#planPill');
  pill.textContent = plan.label;
  pill.className = `pill plan ${plan.id}`;
  pill.title = subscription?.cancelAtPeriodEnd && subscription.currentPeriodEnd
    ? `Cancels on ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}`
    : subscription?.status === 'past_due' ? 'Payment failed: update your card under Billing' : '';
  if (subscription?.status === 'past_due') pill.classList.add('warn');
  $('#usage').textContent = `AI ${usage.ai.used}/${usage.ai.limit} · Market ${usage.market.used}/${usage.market.limit}`;
  $('#userEmail').textContent = acc.user.email;
  $$('.usage-note').forEach((n) => {
    const u = usage[n.dataset.feature];
    if (u) n.textContent = `${u.used} of ${u.limit} used this month`;
  });
  $('#upgradeBtn').hidden = !(state.status.billing && plan.id === 'free');
  $('#billingBtn').hidden = !(state.status.billing && acc.canManageBilling);
}

async function refreshAccount() {
  try {
    state.account = await api.me();
    renderAccount();
  } catch (err) {
    console.error(err);
  }
}

$('#upgradeBtn').addEventListener(
  'click',
  guard(async () => {
    $('#upgradeBtn').disabled = true;
    try {
      location.href = (await api.checkout()).url;
    } finally {
      $('#upgradeBtn').disabled = false;
    }
  }),
);
$('#billingBtn').addEventListener('click', guard(async () => (location.href = (await api.billingPortal()).url)));
$('#logoutBtn').addEventListener(
  'click',
  guard(async () => {
    const { redirect } = await api.logout();
    // with Auth0, also end the provider session so the next sign-in asks again
    location.href = redirect || '/login.html';
  }),
);

// ------------------------------------------------------------------ boot
(async function boot() {
  try {
    const [status, account, g, inbox] = await Promise.all([api.status(), api.me(), api.graph(), api.inbox()]);
    state.status = status;
    state.account = account;
    state.inbox = inbox;
    const pill = $('#aiStatus');
    pill.textContent = status.ai === 'anthropic' ? `AI: ${status.model}` : status.ai === 'mock' ? 'AI: mock' : 'AI: off';
    pill.className = `pill ${status.ai}`;
    if (status.sourceUrl) {
      $('#sourceLink').href = status.sourceUrl;
      $('#sourceLink').hidden = false;
    }
    renderAccount();
    renderFeeds();
    syncIngestMode();
    setGraph(g);
    renderInbox();
    setTimeout(() => graph.fit(), 900);

    const billing = new URLSearchParams(location.search).get('billing');
    if (billing) {
      history.replaceState(null, '', location.pathname);
      if (billing === 'success') {
        toast('Thanks for subscribing. Pro unlocks as soon as Stripe confirms the payment.');
        // the webhook usually lands within seconds; poll briefly so the plan flips without a reload
        for (let i = 0; i < 6 && state.account.plan.id === 'free'; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          await refreshAccount();
        }
      }
    }
  } catch (err) {
    if (err.message !== 'Signed out') toast(`Could not load: ${err.message}`, 'error');
  }
})();
