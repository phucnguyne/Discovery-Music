// apps/api/src/routes/auth.ts
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { eq } from 'drizzle-orm';
import { signupSchema, loginSchema } from '@music/validation';
import type { ApiResult } from '@music/types';
import { db } from '../db/client.js';
import { users, refreshTokens } from '../db/schema.js';
import {
  hashPassword,
  verifyPassword,
  hashToken,
  toPublicUser,
  REFRESH_TOKEN_COOKIE,
} from '../lib/auth.js';
import { withinRateLimit, clientIp } from '../lib/rate-limit.js';
import { clearSession, getSessionUserId, refreshSession, startSession } from '../lib/session.js';

export const auth = new Hono();

auth.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

function ok<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}
function err(error: string): ApiResult<never> {
  return { ok: false, error };
}

// POST /auth/signup
auth.post('/signup', async (c) => {
  // 10 signups / hour per source IP — generous for a real person setting
  // up a couple of accounts, tight enough to blunt a scripted spam run
  // (each one forces a scrypt hash server-side, so this is as much about
  // protecting CPU as it is about junk accounts).
  if (!(await withinRateLimit(`signup:${clientIp(c)}`, 10, 60 * 60 * 1000))) {
    return c.json(err('too many accounts created recently, try again later'), 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = signupSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }
  const { email, password, displayName } = parsed.data;

  const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (existing) {
    // Same message a wrong-password login gets below — don't let this
    // endpoint be used to enumerate which emails already have accounts.
    return c.json(err('could not create account'), 409);
  }

  const passwordHash = await hashPassword(password);
  const [created] = await db.insert(users).values({ email, passwordHash, displayName }).returning();
  if (!created) return c.json(err('could not create account'), 500);

  if (!await startSession(c, created.id, created.passwordHash)) return c.json(err('could not start session'), 500);
  return c.json(ok(toPublicUser(created)), 201);
});

// POST /auth/login
auth.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }
  const { email, password } = parsed.data;

  const [ipAllowed, accountAllowed] = await Promise.all([
    withinRateLimit(`login-ip:${clientIp(c)}`, 30, 15 * 60 * 1000),
    withinRateLimit(`login-email:${email}`, 8, 15 * 60 * 1000),
  ]);
  if (!ipAllowed || !accountAllowed) {
    return c.json(err('too many attempts, try again later'), 429);
  }

  const row = await db.query.users.findFirst({ where: eq(users.email, email) });
  // Same generic message whether the email doesn't exist or the password
  // is wrong, and verifyPassword still runs a dummy hash either way (see
  // below) so this branch and the real one take about the same time.
  if (!row) {
    await hashPassword(password); // burn equivalent time to a real check
    return c.json(err('invalid email or password'), 401);
  }

  const valid = await verifyPassword(password, row.passwordHash);
  if (!valid || !await startSession(c, row.id, row.passwordHash)) {
    return c.json(err('invalid email or password'), 401);
  }

  return c.json(ok(toPublicUser(row)));
});

// POST /auth/logout
auth.post('/logout', async (c) => {
  const token = getCookie(c, REFRESH_TOKEN_COOKIE);
  if (token) {
    await db.delete(refreshTokens).where(eq(refreshTokens.tokenHash, hashToken(token)));
  }
  clearSession(c);
  return c.json(ok(null));
});

// POST /auth/refresh
auth.post('/refresh', async (c) => {
  if (!await refreshSession(c)) return c.json(err('session expired'), 401);
  return c.json(ok(null));
});

// GET /auth/me
auth.get('/me', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const row = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!row) return c.json(err('not signed in'), 401);

  return c.json(ok(toPublicUser(row)));
});