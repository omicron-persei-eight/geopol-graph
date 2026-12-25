import { Router } from 'express';
import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { ObjectId } from 'mongodb';
import { rateLimit } from 'express-rate-limit';
import { ModelError } from '../src/model/DualMatrix.js';
import { TX_COOKIE } from './oidc.js';

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;
const SESSION_DAYS = 30;
export const COOKIE = 'sid';

// ---------------------------------------------------------------- passwords

/** scrypt$N$r$p$salt$hash: parameters travel with the hash so they can be raised later. */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return timingSafeEqual(actual, expected);
}

// Used so a login for an unknown email costs the same time as a wrong password.
const DUMMY_HASH = await hashPassword('timing-equaliser-not-a-real-password');

// ---------------------------------------------------------------- sessions

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const cookieSecure = () => process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';

function setSessionCookie(res, token, maxAgeMs) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: cookieSecure(), path: '/', maxAge: maxAgeMs });
}

async function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  // only the hash is stored, so a database leak does not hand out live sessions
  await db.sessions.insertOne({ _id: sha256(token), userId, expiresAt, createdAt: new Date() });
  return { token, expiresAt };
}

/** Attaches req.user (and req.ws, the workspace id) or answers 401. */
export function requireUser(db) {
  return async (req, res, next) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (!token) return res.status(401).json({ error: 'Sign in required' });
      const session = await db.sessions.findOne({ _id: sha256(token), expiresAt: { $gt: new Date() } });
      const user = session && (await db.users.findOne({ _id: session.userId }));
      if (!user) return res.status(401).json({ error: 'Session expired. Sign in again.' });
      req.user = user;
      req.ws = String(user.workspaceId);
      req.sessionId = session._id;
      next();
    } catch (err) {
      next(err);
    }
  };
}

// ---------------------------------------------------------------- routes

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function readCredentials(body) {
  const email = String(body?.email ?? '').trim().toLowerCase();
  const password = String(body?.password ?? '');
  if (!EMAIL_RE.test(email) || email.length > 254) throw new ModelError('Enter a valid email address');
  if (password.length < 10) throw new ModelError('Password must be at least 10 characters');
  if (password.length > 200) throw new ModelError('Password is too long');
  return { email, password };
}

export const publicUser = (u) => ({ id: String(u._id), email: u.email, createdAt: u.createdAt });

/** New user + their own workspace (seeded by onWorkspaceCreated). Throws 409 if the email is taken. */
async function createAccount(db, onWorkspaceCreated, fields) {
  const userId = new ObjectId();
  const workspaceId = new ObjectId();
  const user = { _id: userId, ...fields, workspaceId, createdAt: new Date() };
  try {
    await db.users.insertOne(user);
  } catch (err) {
    if (err?.code === 11000) throw new ModelError('An account with that email already exists', 409);
    throw err;
  }
  await db.workspaces.insertOne({ _id: workspaceId, ownerId: userId, name: 'My map', createdAt: new Date() });
  await onWorkspaceCreated?.(String(workspaceId));
  return user;
}

/**
 * Map a verified identity from the provider to a user: by `sub`, else link an existing account with
 * the same verified email, else create one. Unverified emails are refused, so nobody can claim
 * someone else's account (or farm free-plan quota) with an address they don't own.
 */
async function userFromClaims(db, onWorkspaceCreated, claims) {
  const sub = String(claims?.sub ?? '');
  if (!sub) throw new ModelError('The sign-in provider did not return a user id', 400);
  const existing = await db.users.findOne({ oidcSub: sub });
  if (existing) return existing;

  const email = String(claims.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new ModelError('Your sign-in provider did not share an email address. Use an email sign-up instead.', 400);
  if (claims.email_verified !== true) {
    throw new ModelError('Please verify your email address (check your inbox for the link), then sign in again.', 403);
  }
  const linked = await db.users.findOneAndUpdate(
    { email, oidcSub: { $exists: false } },
    { $set: { oidcSub: sub } },
    { returnDocument: 'after' },
  );
  if (linked) return linked;
  try {
    return await createAccount(db, onWorkspaceCreated, { email, oidcSub: sub });
  } catch (err) {
    if (err?.status === 409) throw new ModelError('That email is already linked to a different sign-in. Use that one.', 409);
    throw err;
  }
}

/**
 * With OIDC (Auth0) configured:
 *   GET  /api/auth/login[?signup=1]   → redirect to the provider (sign-in or sign-up screen)
 *   GET  /api/auth/callback           → provider redirects back; creates/links the user, signs in
 *   POST /api/auth/logout             → { redirect } to end the provider session too
 * Without it (self-hosting, tests), local accounts:
 *   POST /api/auth/signup  {email, password}  → creates user + workspace (seeded), signs in
 *   POST /api/auth/login   {email, password}
 *   POST /api/auth/logout
 */
export function authRouter({ db, onWorkspaceCreated, oidc = null }) {
  const r = Router();
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: Number(process.env.AUTH_RATE_LIMIT) || 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a few minutes.' },
  });

  const signIn = async (res, userId) => {
    const { token } = await createSession(db, userId);
    setSessionCookie(res, token, SESSION_DAYS * 864e5);
  };

  if (oidc) {
    r.get('/login', limiter, h(async (req, res) => oidc.start(req, res, { signup: req.query.signup === '1' })));

    r.get('/callback', async (req, res) => {
      try {
        const claims = await oidc.finish(req, res, parseCookies(req.headers.cookie)[TX_COOKIE]);
        const user = await userFromClaims(db, onWorkspaceCreated, claims);
        await signIn(res, user._id);
        res.redirect('/');
      } catch (err) {
        if (!(err instanceof ModelError)) console.error('oidc callback', err);
        const msg = err instanceof ModelError ? err.message : 'Sign-in failed. Try again.';
        res.redirect(`/login.html?error=${encodeURIComponent(msg)}`);
      }
    });

    const passwordOff = () => {
      throw new ModelError('This server signs in with Auth0. Use "Continue" on the sign-in page.', 404);
    };
    r.post('/signup', passwordOff);
    r.post('/login', passwordOff);
  } else {
    r.post('/signup', limiter, h(async (req, res) => {
      const { email, password } = readCredentials(req.body);
      const user = await createAccount(db, onWorkspaceCreated, { email, passwordHash: await hashPassword(password) });
      await signIn(res, user._id);
      res.status(201).json({ user: { id: String(user._id), email } });
    }));

    r.post('/login', limiter, h(async (req, res) => {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      const user = await db.users.findOne({ email });
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok) throw new ModelError('Wrong email or password', 401);
      await signIn(res, user._id);
      res.json({ user: publicUser(user) });
    }));
  }

  r.post('/logout', h(async (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) await db.sessions.deleteOne({ _id: sha256(token) });
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true, redirect: oidc ? await oidc.logoutUrl().catch(() => null) : null });
  }));

  return r;
}
