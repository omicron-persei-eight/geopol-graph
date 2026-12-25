// Import a legacy data/db.json (or any dense or sparse graph file) into one account's workspace.
//   node scripts/import-json.js --email you@example.com [--file data/db.json]
// Replaces that workspace's stories and links. Inbox candidates in the file are added to its inbox.
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { connectDb } from '../server/db.js';
import { GraphRepo } from '../server/graphRepo.js';
import { DualMatrix } from '../src/model/DualMatrix.js';

const { values } = parseArgs({ options: { email: { type: 'string' }, file: { type: 'string', default: 'data/db.json' } } });
if (!values.email) {
  console.error('Usage: node scripts/import-json.js --email you@example.com [--file data/db.json]');
  process.exit(1);
}

const data = JSON.parse(await readFile(values.file, 'utf8'));
const model = Array.isArray(data.links) ? DualMatrix.fromSparse(data) : new DualMatrix(data);

const db = await connectDb();
try {
  const user = await db.users.findOne({ email: values.email.trim().toLowerCase() });
  if (!user) throw new Error(`No account for ${values.email}. Sign up in the app first.`);
  const ws = String(user.workspaceId);
  const repo = new GraphRepo(db);
  await repo.replaceAll(ws, model);
  const inbox = Array.isArray(data.inbox) ? data.inbox : [];
  await repo.addToInbox(ws, inbox);
  console.log(`Imported ${model.size} stories, ${model.toLinks().length} links and ${inbox.length} inbox items into ${values.email}'s workspace.`);
} finally {
  await db.close();
}
