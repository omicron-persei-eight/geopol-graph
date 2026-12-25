import 'dotenv/config';
import { connectDb } from './db.js';
import { createApp } from './app.js';
import { aiMode } from './claude.js';
import { billingEnabled } from './billing.js';

const PORT = Number(process.env.PORT) || 5173;
// Loopback by default, so a dev server isn't reachable from the local network.
// Set HOST=0.0.0.0 (or a specific interface) to serve other machines, e.g. in a container or behind a proxy.
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const db = await connectDb();
const app = createApp({ db });

const server = app.listen(PORT, HOST, () => {
  const shown = LOOPBACK.has(HOST) ? 'localhost' : HOST.includes(':') ? `[${HOST}]` : HOST;
  console.log(`Geopol Graph running at http://${shown}:${PORT}  (AI: ${aiMode()}, billing: ${billingEnabled() ? 'stripe' : 'off'})`);
  if (!LOOPBACK.has(HOST)) console.warn(`Listening on ${HOST}: reachable from other machines. Use HOST=127.0.0.1 for local-only.`);
});
server.on('error', (err) => {
  console.error(`Could not listen on ${HOST}:${PORT}: ${err.message}`);
  process.exit(1);
});

const shutdown = () => server.close(() => db.close().finally(() => process.exit(0)));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
