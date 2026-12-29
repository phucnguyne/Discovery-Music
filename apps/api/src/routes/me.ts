// apps/api/src/routes/me.ts
import { Hono } from 'hono';
import { eq, desc, and, inArray, count, lt, or, sql, isNotNull, getTableColumns } from 'drizzle-orm';
import {
  recordListenSchema,
  updateAccountSchema,
  trackSnapshotSchema,
  artistSnapshotSchema,
  createPlaylistSchema,
} from '@music/validation';
import type {
  ApiResult,
  ListeningEvent,
  RecentlyPlayedTrack,
  MostPlayedTrack,
  Track,
  FavoriteTrack,
  FollowedArtist,
  PlaylistSummary,
  PlaylistPage,
  PlaylistDetail,
} from '@music/types';
import { db } from '../db/client.js';
import { listeningEvents, favorites, followedArtists, playlists, playlistTracks, refreshTokens, users } from '../db/schema.js';
import { clearSession, getSessionUserId } from '../lib/session.js';
import { relatedCatalogTracks } from '../lib/catalog-ranking.js';
import { hashPassword, verifyPassword, toPublicUser } from '../lib/auth.js';

export const me = new Hono();

me.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

function ok<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}
function err(error: string): ApiResult<never> {
  return { ok: false, error };
}

// PATCH /me — update displayName and/or password. See updateAccountSchema
// for why a password change also requires currentPassword.
me.patch('/', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const body = await c.req.json().catch(() => null);
  const parsed = updateAccountSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  const row = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!row) return c.json(err('not signed in'), 401);

  const updates: Partial<typeof users.$inferInsert> = {};

  if (parsed.data.newPassword) {
    // Schema's refine() already guarantees currentPassword is present
    // whenever newPassword is.
    const currentValid = await verifyPassword(parsed.data.currentPassword as string, row.passwordHash);
    if (!currentValid) return c.json(err('current password is incorrect'), 401);
    updates.passwordHash = await hashPassword(parsed.data.newPassword);
  }
  if (parsed.data.displayName !== undefined) {
    updates.displayName = parsed.data.displayName;
  }

  if (parsed.data.avatar !== undefined) updates.avatar = parsed.data.avatar;

  const updated = await db.transaction(async (tx) => {
    const [account] = await tx.update(users).set(updates).where(and(
      eq(users.id, userId),
      updates.passwordHash ? eq(users.passwordHash, row.passwordHash) : undefined,
    )).returning();
    if (account && updates.passwordHash) {
      await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId));
    }
    return account;
  });
  if (!updated && updates.passwordHash) return c.json(err('current password is incorrect'), 401);
  if (!updated) return c.json(err('could not update account'), 500);
  if (updates.passwordHash) clearSession(c);

  return c.json(ok(toPublicUser(updated)));
});

// POST /me/listening-events — the player fires this (fire-and-forget) the
// moment a track actually starts playing. Requires auth; logged-out plays
// simply aren't recorded — @music/api-client's recordListen() swallows the
// resulting 401 rather than surfacing it as a playback error.
me.post('/listening-events', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const body = await c.req.json().catch(() => null);
  const parsed = recordListenSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  await db.insert(listeningEvents).values({
    id: parsed.data.eventId,
    userId,
    artistId: parsed.data.artistId,
    genre: parsed.data.genre,
    trackId: parsed.data.trackId,
    title: parsed.data.title,
    artistName: parsed.data.artistName,
    albumTitle: parsed.data.albumTitle,
    coverUrl: parsed.data.coverUrl,
    previewUrl: parsed.data.previewUrl,
    durationMs: parsed.data.durationMs,
  }).onConflictDoNothing({ target: listeningEvents.id });
  return c.json(ok(null), 201);
});

// Lightweight listening history for clients that only need artist and genre.
me.get('/listening-events', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const requested = Number(c.req.query('limit') ?? 50);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 200) : 50;

  const rows = await db.query.listeningEvents.findMany({
    where: eq(listeningEvents.userId, userId),
    orderBy: [desc(listeningEvents.playedAt)],
    limit,
  });

  const events: ListeningEvent[] = rows.map((row) => ({
    artistId: row.artistId,
    genre: row.genre ?? undefined,
    playedAt: row.playedAt.toISOString(),
  }));
  return c.json(ok(events));
});

// GET /me/recently-played?limit=30 — same table as listening-events above,
// filtered to rows that actually have a track snapshot (skips any legacy
// rows recorded before this feature existed, or a chart-sourced play that
// only had artistId/genre — see recordListenSchema's comment).
me.get('/recently-played', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const requested = Number(c.req.query('limit') ?? 30);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 100) : 30;

  const rows = await db.query.listeningEvents.findMany({
    where: and(eq(listeningEvents.userId, userId), availableTrackSnapshot),
    orderBy: [desc(listeningEvents.playedAt), desc(listeningEvents.id)],
    limit,
  });
  return c.json(ok(rows.map(toRecentlyPlayed).filter((track) => track !== null)));
});

const availableTrackSnapshot = and(isNotNull(listeningEvents.trackId), isNotNull(listeningEvents.title), isNotNull(listeningEvents.artistName));

function toRecentlyPlayed(row: typeof listeningEvents.$inferSelect): RecentlyPlayedTrack | null {
  if (!row.trackId || !row.title || !row.artistName) return null;
  return {
    id: row.trackId, title: row.title, artistId: row.artistId, artistName: row.artistName,
    albumTitle: row.albumTitle ?? undefined, coverUrl: row.coverUrl ?? '',
    previewUrl: row.previewUrl ?? undefined, durationMs: row.durationMs ?? undefined,
    genre: row.genre ?? undefined, playedAt: row.playedAt.toISOString(),
  };
}

me.delete('/recently-played/:id', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);
  const id = c.req.param('id');
  if (!id || id.length > 64) return c.json(err('invalid track id'), 400);
  await db.delete(listeningEvents).where(and(eq(listeningEvents.userId, userId), eq(listeningEvents.trackId, id)));
  return c.json(ok(null));
});

me.get('/most-played', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);
  const offset = Number(c.req.query('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) return c.json(err('invalid offset'), 400);
  const limit = Number(c.req.query('limit') ?? 20);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) return c.json(err('invalid limit'), 400);
  const ranked = rankedListening(userId);
  const rows = await db.select().from(ranked).where(eq(ranked.rowNumber, 1))
    .orderBy(desc(ranked.playCount), desc(ranked.playedAt), ranked.trackId).limit(limit + 1).offset(offset);
  const tracks: MostPlayedTrack[] = rows.slice(0, limit).flatMap((row) => {
    const track = toRecentlyPlayed(row);
    return track ? [{ ...track, playCount: row.playCount }] : [];
  });
  return c.json(ok({ tracks, hasMore: rows.length > limit }));
});

function rankedListening(userId: string) {
  return db.select({
    ...getTableColumns(listeningEvents),
    playCount: sql<number>`count(*) over (partition by ${listeningEvents.trackId})`.mapWith(Number).as('play_count'),
    rowNumber: sql<number>`row_number() over (partition by ${listeningEvents.trackId}
      order by ${listeningEvents.playedAt} desc, ${listeningEvents.id} desc)`.as('row_number'),
  }).from(listeningEvents).where(and(eq(listeningEvents.userId, userId), availableTrackSnapshot)).as('ranked');
}

me.get('/recommendations', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);
  const ranked = rankedListening(userId);
  const history = await db.select().from(ranked).where(eq(ranked.rowNumber, 1))
    .orderBy(desc(ranked.playCount), desc(ranked.playedAt), ranked.trackId).limit(8);
  const artists = new Set<string>();
  const seeds = history.flatMap((row) => {
    const track = toRecentlyPlayed(row);
    if (!track) return [];
    const group = track.artistId || track.artistName;
    if (artists.has(group)) return [];
    artists.add(group);
    return [track];
  }).slice(0, 2);

  const results = await Promise.allSettled(seeds.map((track) => relatedCatalogTracks(track)));
  const related = results.map((result) => result.status === 'fulfilled' ? result.value : null);
  if (related.length && related.every((result) => !result)) return c.json(err('recommendations are temporarily unavailable'), 503);
  const groups = related.map((result) => result?.tracks ?? []);
  const candidates = new Map<string, Track>();
  for (let index = 0; index < 30; index++) {
    for (const group of groups) {
      const track = group[index];
      if (track && !candidates.has(track.id)) candidates.set(track.id, track);
    }
  }
  if (!candidates.size) return c.json(ok({ tracks: [], seeds: seeds.map(({ title }) => title) }));

  const played = await db.selectDistinct({ id: listeningEvents.trackId }).from(listeningEvents)
    .where(and(eq(listeningEvents.userId, userId), inArray(listeningEvents.trackId, [...candidates.keys()])));
  for (const { id } of played) if (id) candidates.delete(id);
  const tracks = [...candidates.values()].slice(0, 12);
  return c.json(ok({ tracks, seeds: seeds.map(({ title }) => title) }));
});

// POST /me/favorites — idempotent: favoriting an already-favorited track
// is a harmless no-op (ON CONFLICT DO NOTHING via the table's unique
// constraint on (userId, trackId)), not an error.
me.post('/favorites', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const body = await c.req.json().catch(() => null);
  const parsed = trackSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  await db
    .insert(favorites)
    .values({ userId, ...parsed.data })
    .onConflictDoNothing({ target: [favorites.userId, favorites.trackId] });

  return c.json(ok(null), 201);
});

// DELETE /me/favorites/:trackId
me.delete('/favorites/:trackId', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const trackId = c.req.param('trackId');
  await db.delete(favorites).where(and(eq(favorites.userId, userId), eq(favorites.trackId, trackId)));
  return c.json(ok(null));
});

// POST /me/favorites/check — body { trackIds: string[] } -> which of them
// are already favorited. Lets a page with many tracks (search results, a
// whole album) find out real favorite-state for all of them in one round
// trip instead of one request per track.
me.post('/favorites/check', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(ok<string[]>([])); // logged out = nothing is favorited, not an error

  const body = await c.req.json().catch(() => null);
  const trackIds = Array.isArray(body?.trackIds) ? body.trackIds.filter((t: unknown) => typeof t === 'string') : [];
  if (trackIds.length === 0) return c.json(ok<string[]>([]));

  const rows = await db.query.favorites.findMany({
    where: and(eq(favorites.userId, userId), inArray(favorites.trackId, trackIds)),
    columns: { trackId: true },
  });
  return c.json(ok(rows.map((r) => r.trackId)));
});

// GET /me/favorites — most-recently-favorited first.
me.get('/favorites', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const rows = await db.query.favorites.findMany({
    where: eq(favorites.userId, userId),
    orderBy: [desc(favorites.createdAt)],
  });

  const tracks: FavoriteTrack[] = rows.map((row) => ({
    id: row.trackId,
    title: row.title,
    artistId: row.artistId,
    artistName: row.artistName,
    albumTitle: row.albumTitle ?? undefined,
    coverUrl: row.coverUrl ?? '',
    previewUrl: row.previewUrl ?? undefined,
    durationMs: row.durationMs ?? undefined,
    genre: row.genre ?? undefined,
    favoritedAt: row.createdAt.toISOString(),
  }));
  return c.json(ok(tracks));
});

// POST /me/following — idempotently save an artist snapshot for this user.
me.post('/following', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const body = await c.req.json().catch(() => null);
  const parsed = artistSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  await db
    .insert(followedArtists)
    .values({ userId, ...parsed.data })
    .onConflictDoNothing({ target: [followedArtists.userId, followedArtists.artistId] });
  return c.json(ok(null), 201);
});

// DELETE /me/following/:artistId
me.delete('/following/:artistId', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const artistId = c.req.param('artistId');
  await db
    .delete(followedArtists)
    .where(and(eq(followedArtists.userId, userId), eq(followedArtists.artistId, artistId)));
  return c.json(ok(null));
});

// POST /me/following/check — return followed artist ids for a batch.
me.post('/following/check', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(ok<string[]>([]));

  const body = await c.req.json().catch(() => null);
  const artistIds = Array.isArray(body?.artistIds)
    ? body.artistIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, 100)
    : [];
  if (artistIds.length === 0) return c.json(ok<string[]>([]));

  const rows = await db
    .select({ artistId: followedArtists.artistId })
    .from(followedArtists)
    .where(and(eq(followedArtists.userId, userId), inArray(followedArtists.artistId, artistIds)));
  return c.json(ok(rows.map((row) => row.artistId)));
});

// GET /me/following — most recently followed first.
me.get('/following', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const rows = await db.query.followedArtists.findMany({
    where: eq(followedArtists.userId, userId),
    orderBy: [desc(followedArtists.followedAt)],
  });
  const artists: FollowedArtist[] = rows.map((row) => ({
    id: row.artistId,
    name: row.name,
    genre: row.genre ?? undefined,
    profileUrl: row.profileUrl ?? undefined,
    followedAt: row.followedAt.toISOString(),
  }));
  return c.json(ok(artists));
});

// Create the playlist and its first track in a single transaction.
me.post('/playlists', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const body = await c.req.json().catch(() => null);
  const parsed = createPlaylistSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  const created = await db.transaction(async (tx) => {
    const [playlist] = await tx.insert(playlists).values({ userId, name: parsed.data.name }).returning();
    if (!playlist) throw new Error('Playlist insert did not return a row');
    await tx.insert(playlistTracks).values({ playlistId: playlist.id, ...parsed.data.track });
    return playlist;
  });

  const summary: PlaylistSummary = {
    id: created.id,
    name: created.name,
    createdAt: created.createdAt.toISOString(),
    trackCount: 1,
  };
  return c.json(ok(summary), 201);
});

// The unpaginated response remains available to older clients.
me.get('/playlists', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const rawLimit = c.req.query('limit');
  const cursor = c.req.query('cursor');
  const paginated = rawLimit !== undefined || cursor !== undefined;
  const limit = Number(rawLimit ?? 20);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return c.json(err('invalid playlist limit'), 400);
  const [cursorTime, cursorId] = cursor?.split('~') ?? [];
  const cursorDate = new Date(cursorTime ?? '');
  if (cursor !== undefined && (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z~[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cursor)
    || !cursorTime || !cursorId || !Number.isFinite(cursorDate.getTime())
    || cursorDate.toISOString() !== cursorTime.replace(/\.(\d{3})\d{3}Z$/, '.$1Z')
  )) return c.json(err('invalid playlist cursor'), 400);

  const cursorTimestamp = sql`${cursorTime}::timestamptz`;
  const selection = db.select({ id: playlists.id, name: playlists.name, createdAt: playlists.createdAt })
    .from(playlists)
    .where(and(eq(playlists.userId, userId), cursorId ? or(
      lt(playlists.createdAt, cursorTimestamp),
      and(eq(playlists.createdAt, cursorTimestamp), lt(playlists.id, cursorId)),
    ) : undefined))
    .orderBy(desc(playlists.createdAt), desc(playlists.id));
  const page = (paginated ? selection.limit(limit + 1) : selection).as('playlist_page');
  const rows = await db.select({
    id: page.id,
    name: page.name,
    createdAt: page.createdAt,
    // PostgreSQL keeps microseconds. JS Date only keeps milliseconds.
    cursorTime: sql<string>`to_char(${page.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    trackCount: count(playlistTracks.id),
  }).from(page)
    .leftJoin(playlistTracks, eq(playlistTracks.playlistId, page.id))
    .groupBy(page.id, page.name, page.createdAt)
    .orderBy(desc(page.createdAt), desc(page.id));

  const summaries: PlaylistSummary[] = (paginated ? rows.slice(0, limit) : rows).map((row) => ({
    id: row.id, name: row.name, createdAt: row.createdAt.toISOString(), trackCount: row.trackCount,
  }));
  if (!paginated) return c.json(ok(summaries));
  const last = rows[limit - 1];
  return c.json(ok<PlaylistPage>({
    playlists: summaries,
    nextCursor: rows.length > limit && last ? `${last.cursorTime}~${last.id}` : null,
  }));
});

// DELETE /me/playlists/:id — only the owner can delete it; a stranger's
// playlist id just 404s rather than confirming it exists.
me.delete('/playlists/:id', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const id = c.req.param('id');
  const owned = await db.query.playlists.findFirst({ where: and(eq(playlists.id, id), eq(playlists.userId, userId)) });
  if (!owned) return c.json(err('playlist not found'), 404);

  await db.delete(playlists).where(eq(playlists.id, id));
  return c.json(ok(null));
});

// GET /me/playlists/:id — a playlist's own info plus its tracks, oldest
// added first (the order you built it in).
me.get('/playlists/:id', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const id = c.req.param('id');
  const playlist = await db.query.playlists.findFirst({ where: and(eq(playlists.id, id), eq(playlists.userId, userId)) });
  if (!playlist) return c.json(err('playlist not found'), 404);

  const rows = await db.query.playlistTracks.findMany({
    where: eq(playlistTracks.playlistId, id),
    orderBy: [playlistTracks.addedAt],
  });

  const tracks: PlaylistDetail['tracks'] = rows.map((row) => ({
    id: row.trackId,
    title: row.title,
    artistId: row.artistId,
    artistName: row.artistName,
    albumTitle: row.albumTitle ?? undefined,
    coverUrl: row.coverUrl ?? '',
    previewUrl: row.previewUrl ?? undefined,
    durationMs: row.durationMs ?? undefined,
    genre: row.genre ?? undefined,
    addedAt: row.addedAt.toISOString(),
  }));

  const detail: PlaylistDetail = {
    playlist: { id: playlist.id, name: playlist.name, createdAt: playlist.createdAt.toISOString(), trackCount: tracks.length },
    tracks,
  };
  return c.json(ok(detail));
});

// POST /me/playlists/:id/tracks — idempotent, same reasoning as
// POST /me/favorites (unique constraint on (playlistId, trackId)).
me.post('/playlists/:id/tracks', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const id = c.req.param('id');
  const owned = await db.query.playlists.findFirst({ where: and(eq(playlists.id, id), eq(playlists.userId, userId)) });
  if (!owned) return c.json(err('playlist not found'), 404);

  const body = await c.req.json().catch(() => null);
  const parsed = trackSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(err(parsed.error.issues[0]?.message ?? 'invalid input'), 400);
  }

  await db
    .insert(playlistTracks)
    .values({ playlistId: id, ...parsed.data })
    .onConflictDoNothing({ target: [playlistTracks.playlistId, playlistTracks.trackId] });

  return c.json(ok(null), 201);
});

// DELETE /me/playlists/:id/tracks/:trackId
me.delete('/playlists/:id/tracks/:trackId', async (c) => {
  const userId = await getSessionUserId(c);
  if (!userId) return c.json(err('not signed in'), 401);

  const id = c.req.param('id');
  const trackId = c.req.param('trackId');
  const status = await db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: playlists.id }).from(playlists)
      .where(and(eq(playlists.id, id), eq(playlists.userId, userId))).for('update');
    if (!owned) return 404;
    const tracks = await tx.select({ id: playlistTracks.trackId }).from(playlistTracks)
      .where(eq(playlistTracks.playlistId, id)).limit(2);
    if (tracks.length === 1 && tracks[0]?.id === trackId) return 409;
    await tx.delete(playlistTracks).where(and(eq(playlistTracks.playlistId, id), eq(playlistTracks.trackId, trackId)));
    return 200;
  });
  if (status === 404) return c.json(err('playlist not found'), 404);
  if (status === 409) return c.json(err('keep at least one song in your playlist'), 409);
  return c.json(ok(null));
});
