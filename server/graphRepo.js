import { readFile } from 'node:fs/promises';
import { DualMatrix } from '../src/model/DualMatrix.js';

const HIDE = { projection: { _id: 0, workspaceId: 0 } };
export const INBOX_CAP = 300;

/**
 * Persistence for one workspace's graph.
 *
 * The graph is loaded per request (stories + sparse links → DualMatrix), mutated through
 * the model (which owns validation), then only the changed documents are written back.
 * Nothing is cached in process, so any number of app instances can serve the same workspace.
 */
export class GraphRepo {
  constructor(db) {
    this.db = db;
  }

  async load(ws) {
    const [stories, links] = await Promise.all([
      this.db.stories.find({ workspaceId: ws }, HIDE).sort({ createdAt: 1, id: 1 }).toArray(),
      this.db.links.find({ workspaceId: ws }, HIDE).toArray(),
    ]);
    return DualMatrix.fromSparse({ stories, links });
  }

  countStories(ws) {
    return this.db.stories.countDocuments({ workspaceId: ws });
  }

  async saveStory(ws, story) {
    await this.db.stories.replaceOne({ workspaceId: ws, id: story.id }, { ...story, workspaceId: ws }, { upsert: true });
  }

  async deleteStory(ws, id) {
    await Promise.all([
      this.db.stories.deleteOne({ workspaceId: ws, id }),
      this.db.links.deleteMany({ workspaceId: ws, $or: [{ a: id }, { b: id }] }),
    ]);
  }

  /** Write the current state of one pair from the model: upsert if it holds anything, else delete. */
  async syncLink(ws, model, x, y) {
    const rec = model.linkRecord(x, y);
    const [a, b] = x < y ? [x, y] : [y, x];
    if (rec) await this.db.links.replaceOne({ workspaceId: ws, a, b }, { ...rec, workspaceId: ws }, { upsert: true });
    else await this.db.links.deleteOne({ workspaceId: ws, a, b });
  }

  /** Replace a workspace's whole graph (seeding, import, reset). */
  async replaceAll(ws, model) {
    await Promise.all([this.db.stories.deleteMany({ workspaceId: ws }), this.db.links.deleteMany({ workspaceId: ws })]);
    if (model.stories.length) await this.db.stories.insertMany(model.stories.map((s) => ({ ...s, workspaceId: ws })));
    const links = model.toLinks();
    if (links.length) await this.db.links.insertMany(links.map((l) => ({ ...l, workspaceId: ws })));
  }

  // ------------------------------------------------------------ inbox

  listInbox(ws) {
    return this.db.inbox.find({ workspaceId: ws }, HIDE).sort({ createdAt: -1 }).limit(INBOX_CAP).toArray();
  }

  countInbox(ws) {
    return this.db.inbox.countDocuments({ workspaceId: ws });
  }

  async addToInbox(ws, candidates) {
    if (!candidates.length) return;
    const now = Date.now();
    // later index = older, so the first candidate sorts to the top like the old unshift()
    await this.db.inbox.insertMany(candidates.map((c, i) => ({ ...c, workspaceId: ws, createdAt: new Date(now - i) })));
    const overflow = await this.db.inbox.find({ workspaceId: ws }, { projection: { _id: 1 } }).sort({ createdAt: -1 }).skip(INBOX_CAP).toArray();
    if (overflow.length) await this.db.inbox.deleteMany({ _id: { $in: overflow.map((d) => d._id) } });
  }

  getCandidate(ws, id) {
    return this.db.inbox.findOne({ workspaceId: ws, id }, HIDE);
  }

  async removeCandidate(ws, id) {
    return (await this.db.inbox.deleteOne({ workspaceId: ws, id })).deletedCount;
  }

  clearInbox(ws) {
    return this.db.inbox.deleteMany({ workspaceId: ws });
  }

  // ------------------------------------------------------------ saved AI briefs

  async saveBrief(ws, kind, key, result) {
    await this.db.briefs.insertOne({ ...result, workspaceId: ws, kind, key, createdAt: new Date() });
  }

  listBriefs(ws, key, limit = 10) {
    return this.db.briefs.find({ workspaceId: ws, key }, HIDE).sort({ createdAt: -1 }).limit(limit).toArray();
  }
}

/** Seed graph for a new workspace (sample stories from data/seed.json; accepts dense or sparse files). */
export async function loadSeedModel(seedFile) {
  try {
    const data = JSON.parse(await readFile(seedFile, 'utf8'));
    return Array.isArray(data.links) ? DualMatrix.fromSparse(data) : new DualMatrix(data);
  } catch {
    return new DualMatrix();
  }
}
