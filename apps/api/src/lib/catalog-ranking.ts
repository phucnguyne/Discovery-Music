import { count, desc, sql } from 'drizzle-orm';
import { CACHE_TTL_MS } from '@music/config';
import type { ArtistTrackSort, FavoriteChartTrack, Track } from '@music/types';
import { db } from '../db/client.js';
import { favorites } from '../db/schema.js';
import { cached, cachedCatalogSnapshot, cachedSource } from './cache.js';
import { timeDependency } from './request-timing.js';
import { lookupArtist, lookupArtistAlbums, lookupArtistSongs, lookupTracks } from './itunes-provider.js';
import { fetchAppleArtistTopSongs } from './apple-artist-charts.js';
import { enrichSongs } from './music-charts.js';

export const RANKING_TTL_MS = 60_000;

export function catalogArtist(artistId: string, country: string) {
  return cachedCatalogSnapshot(`artist-identity:${country}:${artistId}`, CACHE_TTL_MS.artist, () => lookupArtist(artistId, country));
}

export function catalogArtistAlbums(artistId: string, country: string) {
  return cachedCatalogSnapshot(`artist-albums:${country}:${artistId}`, CACHE_TTL_MS.artist, () => lookupArtistAlbums(artistId, 200, country));
}

export async function catalogArtistProfile(artistId: string, country: string) {
  const [artist, albums] = await Promise.all([catalogArtist(artistId, country), catalogArtistAlbums(artistId, country)]);
  return artist !== null && albums ? { artist: artist ?? null, albums } : null;
}

function releaseTime(track: Track) {
  return Date.parse(track.releaseDate ?? '') || 0;
}

export async function artistTrackPage(artistId: string, sort: ArtistTrackSort, offset: number, country = 'us') {
  const end = offset + 10;
  if (sort === 'popular') {
    const tracks = await cachedSource(`apple-artist-top-songs:${country}:${artistId}`, CACHE_TTL_MS.charts, async () => {
      const artist = await catalogArtist(artistId, country);
      return artist ? fetchAppleArtistTopSongs(artist, country) : null;
    });
    if (!tracks) return null;
    return { tracks: await enrichSongs(tracks.slice(offset, end), country), hasMore: end < tracks.length };
  }

  const tracks = await cachedSource(`artist-songs:${country}:${artistId}`, CACHE_TTL_MS.artist, () => lookupArtistSongs(artistId, country));
  if (!tracks) return null;
  const sorted = [...tracks].sort((a, b) => {
    const newestFirst = releaseTime(b) - releaseTime(a);
    if (sort === 'title') return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || newestFirst;
    if (sort === 'oldest') return (releaseTime(a) || Infinity) - (releaseTime(b) || Infinity) || 0;
    return newestFirst;
  });
  return { tracks: sorted.slice(offset, end), hasMore: end < sorted.length };
}

export function favoriteChart() {
  return cached<FavoriteChartTrack[] | null>('chart:favorites', RANKING_TTL_MS, async () => {
    const rows = await timeDependency('postgres', () => db
      .select({ trackId: favorites.trackId, favoriteCount: count() })
      .from(favorites)
      .where(sql`${favorites.trackId} ~ '^[0-9]{1,20}$'`)
      .groupBy(favorites.trackId)
      .orderBy(desc(count()), favorites.trackId)
      .limit(50));
    if (rows.length === 0) return [];
    const ids = rows.map(({ trackId }) => trackId).sort();
    const tracks = await cachedSource(`chart:favorites:metadata:${ids.join(',')}`, CACHE_TTL_MS.artist, () => lookupTracks(ids));
    if (!tracks) return null;
    const byId = new Map(tracks.map((track) => [track.id, track]));
    return rows.flatMap(({ trackId, favoriteCount }) => {
      const track = byId.get(trackId);
      return track ? [{ ...track, favoriteCount }] : [];
    }).slice(0, 10);
  });
}
