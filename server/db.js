import { MongoClient } from 'mongodb';

/**
 * MongoDB connection and collections.
 *
 *   users       { _id, email, passwordHash? | oidcSub?, workspaceId, stripeCustomerId?, subscription?, createdAt }
 *   authFlows   { _id: sha256(txId), verifier, state, nonce, expiresAt }   in-flight OIDC sign-ins (TTL)
 *   sessions    { _id: sha256(token), userId, expiresAt }                 (TTL on expiresAt)
 *   workspaces  { _id, ownerId, name, createdAt }
 *   stories     { workspaceId, id, title, region, tags[], date, summary, references[], createdAt, updatedAt }
 *   links       { workspaceId, a, b, influenceAB, influenceBA, affinity, note }     a < b, sparse
 *   inbox       { workspaceId, id, ...candidate, createdAt }
 *   briefs      { workspaceId, kind, key, ...result, createdAt }           saved AI analyses
 *   usage       { userId, period: 'YYYY-MM', counts: { ai, market } }
 *   stripeEvents{ _id: event.id, type, receivedAt }                       webhook idempotency
 */
export async function connectDb(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('MONGODB_URI is not set. For local dev run `docker compose up -d` and set MONGODB_URI=mongodb://localhost:27017/geopol');
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db();
  const c = (name) => db.collection(name);
  const cols = {
    users: c('users'),
    sessions: c('sessions'),
    workspaces: c('workspaces'),
    stories: c('stories'),
    links: c('links'),
    inbox: c('inbox'),
    briefs: c('briefs'),
    usage: c('usage'),
    stripeEvents: c('stripeEvents'),
    authFlows: c('authFlows'),
  };
  await ensureIndexes(cols);
  return { client, db, ...cols, close: () => client.close() };
}

async function ensureIndexes(c) {
  await Promise.all([
    c.users.createIndex({ email: 1 }, { unique: true }),
    c.users.createIndex({ oidcSub: 1 }, { unique: true, partialFilterExpression: { oidcSub: { $type: 'string' } } }),
    c.authFlows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.users.createIndex({ stripeCustomerId: 1 }, { unique: true, partialFilterExpression: { stripeCustomerId: { $type: 'string' } } }),
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.sessions.createIndex({ userId: 1 }),
    c.stories.createIndex({ workspaceId: 1, id: 1 }, { unique: true }),
    c.stories.createIndex({ workspaceId: 1, tags: 1 }),
    c.stories.createIndex({ workspaceId: 1, 'references.url': 1 }),
    c.links.createIndex({ workspaceId: 1, a: 1, b: 1 }, { unique: true }),
    c.links.createIndex({ workspaceId: 1, b: 1 }),
    c.inbox.createIndex({ workspaceId: 1, id: 1 }, { unique: true }),
    c.inbox.createIndex({ workspaceId: 1, createdAt: -1 }),
    c.briefs.createIndex({ workspaceId: 1, key: 1, createdAt: -1 }),
    c.usage.createIndex({ userId: 1, period: 1 }, { unique: true }),
    c.stripeEvents.createIndex({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 }),
  ]);
}
