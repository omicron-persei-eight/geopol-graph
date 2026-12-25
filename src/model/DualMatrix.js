/**
 * DualMatrix — the "double matrix" model behind the story graph.
 *
 * Every story is a row/column index into two N×N matrices:
 *
 *   influence[i][j]  ∈ [-1, 1]   DIRECTED. How story i pushes on story j.
 *                                 +1 = i intensifies / escalates / reinforces j
 *                                 -1 = i dampens / de-escalates / undermines j
 *
 *   affinity[i][j]   ∈ [0, 1]    SYMMETRIC. How thematically entangled i and j are
 *                                 (shared actors, region, resources, theatre), with no
 *                                 claim about causality.
 *
 * An "edge" between two stories exists when any of influence[i][j], influence[j][i]
 * or affinity[i][j] is non-zero. Keeping the two matrices separate lets the UI show
 * "these are related" independently from "this one drives that one", and lets us
 * run matrix maths (e.g. multi-hop ripple effects) on the influence matrix alone.
 *
 * This file is isomorphic: it runs in Node (server) and in the browser (served at /model).
 */

export class ModelError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ModelError';
    this.status = status;
  }
}

const EPS = 1e-9;

export const clamp = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
};

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const makeId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const normTags = (tags) => {
  const list = Array.isArray(tags) ? tags : String(tags ?? '').split(',');
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
};

const normRefs = (refs) =>
  (Array.isArray(refs) ? refs : [])
    .filter((r) => r && typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
    .map((r) => ({
      url: r.url,
      title: String(r.title ?? r.url).slice(0, 300),
      publisher: r.publisher ? String(r.publisher).slice(0, 120) : '',
      publishedAt: r.publishedAt ? String(r.publishedAt).slice(0, 60) : '',
      verified: Boolean(r.verified),
    }));

const square = (n, src) =>
  Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : Number(src?.[i]?.[j]) || 0)),
  );

export class DualMatrix {
  constructor(data = {}) {
    this.stories = (data.stories ?? []).map((s) => ({ ...s, tags: normTags(s.tags), references: normRefs(s.references) }));
    const n = this.stories.length;
    this.influence = square(n, data.influence);
    this.affinity = square(n, data.affinity);
    this.notes = { ...(data.notes ?? {}) };
    this.#reindex();
  }

  #index = new Map();

  #reindex() {
    this.#index = new Map(this.stories.map((s, i) => [s.id, i]));
  }

  get size() {
    return this.stories.length;
  }

  has(id) {
    return this.#index.has(id);
  }

  indexOf(id) {
    const i = this.#index.get(id);
    if (i === undefined) throw new ModelError(`Unknown story: ${id}`, 404);
    return i;
  }

  getStory(id) {
    return this.stories[this.indexOf(id)];
  }

  // ---------------------------------------------------------------- stories (CRUD)

  addStory({ id, title, region = '', tags = [], date = '', summary = '', references = [] } = {}) {
    const t = String(title ?? '').trim();
    if (!t) throw new ModelError('Story title is required');
    const sid = id ? String(id) : makeId();
    if (this.has(sid)) throw new ModelError(`Story already exists: ${sid}`, 409);

    const now = new Date().toISOString();
    const story = {
      id: sid,
      title: t.slice(0, 200),
      region: String(region ?? '').trim().slice(0, 80),
      tags: normTags(tags),
      date: String(date ?? '').slice(0, 30),
      summary: String(summary ?? '').slice(0, 2000),
      references: normRefs(references),
      createdAt: now,
      updatedAt: now,
    };

    this.stories.push(story);
    for (const m of [this.influence, this.affinity]) {
      for (const row of m) row.push(0);
      m.push(new Array(this.stories.length).fill(0));
    }
    this.#reindex();
    return story;
  }

  updateStory(id, patch = {}) {
    const s = this.getStory(id);
    if ('title' in patch) {
      const t = String(patch.title ?? '').trim();
      if (!t) throw new ModelError('Story title cannot be empty');
      s.title = t.slice(0, 200);
    }
    if ('region' in patch) s.region = String(patch.region ?? '').trim().slice(0, 80);
    if ('tags' in patch) s.tags = normTags(patch.tags);
    if ('date' in patch) s.date = String(patch.date ?? '').slice(0, 30);
    if ('summary' in patch) s.summary = String(patch.summary ?? '').slice(0, 2000);
    if ('references' in patch) s.references = normRefs(patch.references);
    s.updatedAt = new Date().toISOString();
    return s;
  }

  /** Append references to a story, skipping URLs it already has. */
  addReferences(id, refs) {
    const s = this.getStory(id);
    const seen = new Set(s.references.map((r) => r.url));
    for (const r of normRefs(refs)) {
      if (!seen.has(r.url)) {
        s.references.push(r);
        seen.add(r.url);
      }
    }
    s.updatedAt = new Date().toISOString();
    return s;
  }

  removeStory(id) {
    const i = this.indexOf(id);
    const [removed] = this.stories.splice(i, 1);
    for (const m of [this.influence, this.affinity]) {
      m.splice(i, 1);
      for (const row of m) row.splice(i, 1);
    }
    for (const k of Object.keys(this.notes)) {
      if (k.split('|').includes(id)) delete this.notes[k];
    }
    this.#reindex();
    return removed;
  }

  // ---------------------------------------------------------------- links

  /**
   * Set any subset of a link's values. Fields left undefined are not touched.
   *   influenceAB: a → b, influenceBA: b → a, affinity: symmetric, note: free text
   */
  setLink(a, b, { influenceAB, influenceBA, affinity, note } = {}) {
    if (a === b) throw new ModelError('A story cannot link to itself');
    const i = this.indexOf(a);
    const j = this.indexOf(b);
    if (influenceAB !== undefined) this.influence[i][j] = clamp(influenceAB, -1, 1);
    if (influenceBA !== undefined) this.influence[j][i] = clamp(influenceBA, -1, 1);
    if (affinity !== undefined) {
      const v = clamp(affinity, 0, 1);
      this.affinity[i][j] = v;
      this.affinity[j][i] = v;
    }
    if (note !== undefined) {
      const text = String(note ?? '').trim().slice(0, 2000);
      if (text) this.notes[pairKey(a, b)] = text;
      else delete this.notes[pairKey(a, b)];
    }
    return this.getLink(a, b);
  }

  getLink(a, b) {
    const i = this.indexOf(a);
    const j = this.indexOf(b);
    return {
      source: a,
      target: b,
      influenceAB: this.influence[i][j],
      influenceBA: this.influence[j][i],
      affinity: this.affinity[i][j],
      note: this.notes[pairKey(a, b)] ?? '',
    };
  }

  removeLink(a, b) {
    const i = this.indexOf(a);
    const j = this.indexOf(b);
    this.influence[i][j] = 0;
    this.influence[j][i] = 0;
    this.affinity[i][j] = 0;
    this.affinity[j][i] = 0;
    delete this.notes[pairKey(a, b)];
  }

  static isLinked(l) {
    return Math.abs(l.influenceAB) > EPS || Math.abs(l.influenceBA) > EPS || l.affinity > EPS;
  }

  /** One entry per linked, unordered pair (i < j). */
  edges({ min = 0 } = {}) {
    const out = [];
    for (let i = 0; i < this.size; i++) {
      for (let j = i + 1; j < this.size; j++) {
        const l = this.getLink(this.stories[i].id, this.stories[j].id);
        const strength = Math.max(Math.abs(l.influenceAB), Math.abs(l.influenceBA), l.affinity);
        if (DualMatrix.isLinked(l) && strength >= min) out.push({ ...l, strength });
      }
    }
    return out;
  }

  /** Direct neighbours of a story, with the link seen from that story's side. */
  neighbors(id) {
    return this.stories
      .filter((s) => s.id !== id)
      .map((s) => ({ story: s, link: this.getLink(id, s.id) }))
      .filter(({ link }) => DualMatrix.isLinked(link));
  }

  /** Weighted degree: total |influence| in + out, plus affinity. */
  centrality() {
    const out = {};
    for (let i = 0; i < this.size; i++) {
      let sum = 0;
      for (let j = 0; j < this.size; j++) {
        sum += Math.abs(this.influence[i][j]) + Math.abs(this.influence[j][i]) + this.affinity[i][j];
      }
      out[this.stories[i].id] = sum;
    }
    return out;
  }

  /**
   * Multi-hop ripple: how a shock to `id` propagates through the influence matrix.
   *   score = Σ_{k=1..hops} decay^(k-1) · (e_i · Aᵏ)
   * Signs compose (a dampener of an escalator is a net dampener), so the result
   * reads as "direction and rough size of the knock-on effect".
   */
  ripple(id, { hops = 3, decay = 0.6 } = {}) {
    const i = this.indexOf(id);
    const n = this.size;
    const h = Math.max(1, Math.min(6, Math.floor(hops)));
    let v = this.influence[i].slice();
    const total = v.slice();
    for (let k = 2; k <= h; k++) {
      const next = new Array(n).fill(0);
      for (let a = 0; a < n; a++) {
        if (Math.abs(v[a]) < EPS) continue;
        for (let b = 0; b < n; b++) next[b] += v[a] * this.influence[a][b];
      }
      v = next;
      const w = decay ** (k - 1);
      for (let b = 0; b < n; b++) total[b] += w * v[b];
    }
    return this.stories
      .map((s, j) => ({ id: s.id, title: s.title, score: total[j], direct: this.influence[i][j] }))
      .filter((r) => r.id !== id && Math.abs(r.score) > 1e-4)
      .sort((x, y) => Math.abs(y.score) - Math.abs(x.score));
  }

  /** Suggest affinity links for unlinked pairs from tag overlap (Jaccard) + same region. */
  suggestLinks({ min = 0.2 } = {}) {
    const out = [];
    for (let i = 0; i < this.size; i++) {
      for (let j = i + 1; j < this.size; j++) {
        const a = this.stories[i];
        const b = this.stories[j];
        if (DualMatrix.isLinked(this.getLink(a.id, b.id))) continue;
        const A = new Set(a.tags);
        const shared = b.tags.filter((t) => A.has(t));
        const union = new Set([...a.tags, ...b.tags]).size;
        let score = union ? shared.length / union : 0;
        const sameRegion = a.region && a.region.toLowerCase() === b.region.toLowerCase();
        if (sameRegion) score += 0.15;
        score = Math.min(1, score);
        if (score >= min) {
          out.push({ source: a.id, target: b.id, affinity: Number(score.toFixed(2)), shared, sameRegion: Boolean(sameRegion) });
        }
      }
    }
    return out.sort((x, y) => y.affinity - x.affinity);
  }

  toJSON() {
    return {
      stories: this.stories,
      influence: this.influence,
      affinity: this.affinity,
      notes: this.notes,
    };
  }

  // ---------------------------------------------------------------- sparse form (persistence)

  /**
   * One record per linked or annotated pair, in canonical order (a < b), so `influenceAB`
   * always means a → b. Storage grows with the number of links instead of N².
   */
  toLinks() {
    const out = [];
    for (let i = 0; i < this.size; i++) {
      for (let j = i + 1; j < this.size; j++) {
        const [x, y] = [this.stories[i].id, this.stories[j].id];
        const [a, b] = x < y ? [x, y] : [y, x];
        const l = this.getLink(a, b);
        if (DualMatrix.isLinked(l) || l.note) {
          out.push({ a, b, influenceAB: l.influenceAB, influenceBA: l.influenceBA, affinity: l.affinity, note: l.note });
        }
      }
    }
    return out;
  }

  /** Canonical link record for one pair (a < b), or null when the pair holds nothing worth storing. */
  linkRecord(x, y) {
    const [a, b] = x < y ? [x, y] : [y, x];
    const l = this.getLink(a, b);
    if (!DualMatrix.isLinked(l) && !l.note) return null;
    return { a, b, influenceAB: l.influenceAB, influenceBA: l.influenceBA, affinity: l.affinity, note: l.note };
  }

  /** Rebuild the dense matrices from stories plus sparse link records. Links to unknown stories are skipped. */
  static fromSparse({ stories = [], links = [] } = {}) {
    const m = new DualMatrix({ stories });
    for (const l of links) {
      if (!l || l.a === l.b || !m.has(l.a) || !m.has(l.b)) continue;
      m.setLink(l.a, l.b, { influenceAB: l.influenceAB ?? 0, influenceBA: l.influenceBA ?? 0, affinity: l.affinity ?? 0, note: l.note ?? '' });
    }
    return m;
  }
}
