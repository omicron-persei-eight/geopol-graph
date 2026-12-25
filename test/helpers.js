// Shared setup for API tests: a throwaway mongod, the app on a random port, and a cookie-aware client.
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.AI_PROVIDER = 'mock';
process.env.AUTH_RATE_LIMIT = '1000';
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
process.env.STRIPE_PRICE_PRO = 'price_test_pro';

const { connectDb } = await import('../server/db.js');
const { createApp } = await import('../server/app.js');

export async function startServer() {
  const mongod = await MongoMemoryServer.create();
  const db = await connectDb(mongod.getUri('geopol-test'));
  const app = createApp({ db });
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    base,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await db.close();
      await mongod.stop();
    },
  };
}

/** A client that keeps its own session cookie, like one browser. */
export function client(base) {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) {
      const [pair] = c.split(';');
      cookie = pair.endsWith('=') ? '' : pair;
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    call,
    signup: (email, password = 'correct horse battery') => call('POST', '/api/auth/signup', { email, password }),
    login: (email, password = 'correct horse battery') => call('POST', '/api/auth/login', { email, password }),
  };
}
