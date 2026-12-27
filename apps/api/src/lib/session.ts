import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { and, eq, gt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { refreshTokens, users } from '../db/schema.js';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  ACCESS_TOKEN_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  verifyAccessToken,
  createAccessToken,
  createRefreshToken,
  hashToken,
} from './auth.js';
import { env } from './env.js';

const secure = env.nodeEnv === 'production';
const cookieOptions = { httpOnly: true, secure, sameSite: secure ? 'None' as const : 'Lax' as const, path: '/' };

export function clearSession(c: Context) {
  deleteCookie(c, REFRESH_TOKEN_COOKIE, { path: '/' });
  deleteCookie(c, ACCESS_TOKEN_COOKIE, { path: '/' });
}

async function issueAccessCookie(c: Context, session: { id: string; userId: string }) {
  const token = await createAccessToken(session.userId, session.id);
  setCookie(c, ACCESS_TOKEN_COOKIE, token, { ...cookieOptions, maxAge: ACCESS_TOKEN_TTL_MS / 1000 });
}

export async function startSession(c: Context, userId: string, verifiedPasswordHash: string) {
  const { token, tokenHash } = createRefreshToken();
  const session = await db.transaction(async (tx) => {
    // Keep session issuance consistent with a password change on another device.
    const [user] = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.id, userId), eq(users.passwordHash, verifiedPasswordHash))).for('share');
    if (!user) return undefined;
    const [created] = await tx.insert(refreshTokens).values({
      userId, tokenHash, expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    }).returning();
    return created;
  });
  if (!session) return false;

  setCookie(c, REFRESH_TOKEN_COOKIE, token, { ...cookieOptions, maxAge: REFRESH_TOKEN_TTL_MS / 1000 });
  await issueAccessCookie(c, session);
  return true;
}

export async function refreshSession(c: Context): Promise<string | null> {
  const token = getCookie(c, REFRESH_TOKEN_COOKIE);
  if (!token) return null;
  const session = await db.query.refreshTokens.findFirst({
    where: and(eq(refreshTokens.tokenHash, hashToken(token)), gt(refreshTokens.expiresAt, new Date())),
    columns: { id: true, userId: true },
  });
  if (!session) {
    clearSession(c);
    return null;
  }
  await issueAccessCookie(c, session);
  return session.userId;
}

export async function getSessionUserId(c: Context): Promise<string | null> {
  const accessToken = getCookie(c, ACCESS_TOKEN_COOKIE);
  if (accessToken) {
    const access = await verifyAccessToken(accessToken);
    if (access) {
      const session = await db.query.refreshTokens.findFirst({
        where: and(
          eq(refreshTokens.id, access.sessionId),
          eq(refreshTokens.userId, access.userId),
          gt(refreshTokens.expiresAt, new Date()),
        ),
        columns: { userId: true },
      });
      if (session) return session.userId;
    }
  }
  return refreshSession(c);
}
