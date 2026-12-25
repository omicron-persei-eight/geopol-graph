---
name: data-ops
description: Inspect or change Geopol Graph data in MongoDB - look up a user or workspace, grant or remove Pro by hand, reset monthly usage, import an old db.json, reseed or wipe a workspace, delete an account. Use for support and admin tasks, and when debugging data problems.
---

# Data operations (MongoDB)

Local shell: `docker exec -it geopol-graph-mongo-1 mongosh geopol`. Run one-off commands with `--quiet --eval '...'`. For a remote database, use `mongosh "$MONGODB_URI"`, but **ask before writing to any non-local database** and say exactly which documents will change.

Collections and fields are documented at the top of `server/db.js`. Key facts:
- `users.workspaceId` is an ObjectId; graph docs store it as a **string** (`stories.workspaceId === String(user.workspaceId)`).
- Links are canonical: `a < b`, and `influenceAB` means a → b.
- Usage is per calendar month (UTC): `usage { userId, period: "YYYY-MM", counts: { ai, market } }`.

## Common tasks
Look up an account (never print `passwordHash`):
```js
const u = db.users.findOne({ email: "x@example.com" }, { passwordHash: 0 });
const ws = String(u.workspaceId);
printjson({ user: u, stories: db.stories.countDocuments({ workspaceId: ws }), links: db.links.countDocuments({ workspaceId: ws }), inbox: db.inbox.countDocuments({ workspaceId: ws }) });
```
Grant or remove Pro manually (comps, staff, refunds). This doesn't touch Stripe:
```js
db.users.updateOne({ email: "x@example.com" }, { $set: { planOverride: "pro" } })
db.users.updateOne({ email: "x@example.com" }, { $unset: { planOverride: "" } })
```
Reset this month's usage:
```js
db.usage.deleteOne({ userId: u._id, period: new Date().toISOString().slice(0, 7) })
```
Sign a user out everywhere: `db.sessions.deleteMany({ userId: u._id })`

Import a legacy `data/db.json` (dense or sparse) into an account. This **replaces** the workspace's stories and links:
```
npm run import:json -- --email x@example.com --file data/db.json
```
Reseed a workspace with the sample map: `npm run import:json -- --email x@example.com --file data/seed.json`

Delete an account completely (confirm with the user first; this is irreversible). Cancel any Stripe subscription in the dashboard first:
```js
const ws = String(u.workspaceId)
for (const c of ["stories", "links", "inbox", "briefs"]) db[c].deleteMany({ workspaceId: ws })
db.workspaces.deleteOne({ _id: u.workspaceId }); db.usage.deleteMany({ userId: u._id }); db.sessions.deleteMany({ userId: u._id }); db.users.deleteOne({ _id: u._id })
```

## Rules
- Write graph changes through the model when you can (`GraphRepo` + `DualMatrix`), not hand-edited documents. The model clamps values and keeps the link and story invariants.
- Never change `subscription` by hand. It's owned by the Stripe webhook (see the `stripe-testing` skill); use `planOverride` instead.
- Back up before bulk changes: `docker exec geopol-graph-mongo-1 mongodump --db geopol --archive=/data/db/backup-$(date +%F).gz --gzip`.
