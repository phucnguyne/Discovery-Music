// apps/web/src/lib/api.ts
//
import { createMusicApiClient, MusicApiError } from '@music/api-client';
import type { User } from '@music/types';

export const apiOrigin = import.meta.env.PUBLIC_API_BASE_URL || 'http://localhost:4322';

const client = createMusicApiClient({ baseUrl: apiOrigin, sessionBaseUrl: '/api' });
const SESSION_TTL_MS = 60_000;
let snapshot: { user: User | null; expiresAt: number } | undefined;
let pendingSession: Promise<User | null> | undefined;

function setSession<T extends User | null>(user: T): T {
  snapshot = { user, expiresAt: Date.now() + SESSION_TTL_MS };
  pendingSession = undefined;
  return user;
}

function getSession(): Promise<User | null> {
  if (typeof window === 'undefined') return client.me();
  if (snapshot && snapshot.expiresAt > Date.now()) return Promise.resolve(snapshot.user);
  if (pendingSession) return pendingSession;

  const request: Promise<User | null> = client.session().then(
    (user) => pendingSession === request ? setSession(user) : snapshot?.user ?? null,
    (error) => {
      if (pendingSession !== request) return snapshot?.user ?? null;
      pendingSession = undefined;
      if (error instanceof MusicApiError && error.status === 401) setSession(null);
      return null;
    },
  );
  pendingSession = request;
  return request;
}

export const api = {
  ...client,
  me: getSession,
  login: async (...args: Parameters<typeof client.login>) => setSession(await client.login(...args)),
  signup: async (...args: Parameters<typeof client.signup>) => setSession(await client.signup(...args)),
  logout: async () => {
    const result = await client.logout();
    setSession(null);
    return result;
  },
  updateAccount: async (input: Parameters<typeof client.updateAccount>[0]) => {
    const user = await client.updateAccount(input);
    setSession(input.newPassword ? null : user);
    return user;
  },
  checkFavorites: async (ids: string[]): Promise<string[]> => ids.length && await getSession() ? client.checkFavorites(ids) : [],
  checkFollowing: async (ids: string[]): Promise<string[]> => ids.length && await getSession() ? client.checkFollowing(ids) : [],
  recordListen: async (...args: Parameters<typeof client.recordListen>) => {
    if (await getSession()) await client.recordListen(...args);
  },
};
