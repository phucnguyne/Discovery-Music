import { and, count, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { CACHE_TTL_MS } from '@music/config';
import type { ArtistTrackSort, FavoriteChartTrack, Track } from '@music/types';
import { db } from '../db/client.js';
import { favorites, listeningEvents } from '../db/schema.js';
import { cached } from './cache.js';
import { lookupArtistSongs, lookupTracks } from './itunes-provider.js';

export const RANKING_TTL_MS = 60_000;

async function artistListenCounts(artistId: string) {
  return cached(`artist-listens:${artistId}`, RANKING_TTL_MS, async () => {
    const rows = await db
      .select({ trackId: listeningEvents.trackId, plays: count() })
      .from(listeningEvents)
      .where(and(eq(listeningEvents.artistId, artistId), isNotNull(listeningEvents.trackId)))
      .groupBy(listeningEvents.trackId);
    return Object.fromEntries(rows.flatMap(({ trackId, plays }) => trackId ? [[trackId, plays]] : []));
  });
}

function releaseTime(track: Track) {
  return Date.parse(track.releaseDate ?? '') || 0;
}

export async function artistTrackPage(artistId: string, sort: ArtistTrackSort, offset: number, country = 'us') {
  const tracks = await cached(`artist-songs:${country}:${artistId}`, CACHE_TTL_MS.artist, () => lookupArtistSongs(artistId, country));
  if (!tracks) return null;
  const plays = sort === 'popular' && tracks.length > 0 ? await artistListenCounts(artistId) : {};
  const sorted = [...tracks].sort((a, b) => {
    const newestFirst = releaseTime(b) - releaseTime(a);
    if (sort === 'popular') return (plays[b.id] ?? 0) - (plays[a.id] ?? 0) || newestFirst;
    if (sort === 'title') return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || newestFirst;
    if (sort === 'oldest') return (releaseTime(a) || Infinity) - (releaseTime(b) || Infinity) || 0;
    return newestFirst;
  });
  const end = offset + 10;
  return { tracks: sorted.slice(offset, end), hasMore: end < sorted.length };
}

export function favoriteChart() {
  return cached<FavoriteChartTrack[] | null>('chart:favorites', RANKING_TTL_MS, async () => {
    const rows = await db
      .select({ trackId: favorites.trackId, favoriteCount: count() })
      .from(favorites)
      .where(sql`${favorites.trackId} ~ '^[0-9]{1,20}$'`)
      .groupBy(favorites.trackId)
      .orderBy(desc(count()), favorites.trackId)
      .limit(50);
    if (rows.length === 0) return [];
    const ids = rows.map(({ trackId }) => trackId).sort();
    const tracks = await cached(`chart:favorites:metadata:${ids.join(',')}`, CACHE_TTL_MS.artist, () => lookupTracks(ids));
    if (!tracks) return null;
    const byId = new Map(tracks.map((track) => [track.id, track]));
    return rows.flatMap(({ trackId, favoriteCount }) => {
      const track = byId.get(trackId);
      return track ? [{ ...track, favoriteCount }] : [];
    }).slice(0, 10);
  });
}
