import { count, desc, sql } from 'drizzle-orm';
import { CACHE_TTL_MS } from '@music/config';
import type { ArtistTrackSort, FavoriteChartTrack, Track } from '@music/types';
import { db } from '../db/client.js';
import { favorites } from '../db/schema.js';
import { cached, cachedCatalogSnapshot, cachedSource } from './cache.js';
import { timeDependency } from './request-timing.js';
import { lookupArtist, lookupArtistAlbums, lookupArtistSongs, lookupTracks, searchTracks } from './itunes-provider.js';
import { fetchAppleArtistTopSongs } from './apple-artist-charts.js';
import { enrichSongs } from './music-charts.js';
import { genreSlugForName } from './genres.js';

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

  const tracks = await catalogArtistSongs(artistId, country);
  if (!tracks) return null;
  const sorted = [...tracks].sort((a, b) => {
    const newestFirst = releaseTime(b) - releaseTime(a);
    if (sort === 'title') return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || newestFirst;
    if (sort === 'oldest') return (releaseTime(a) || Infinity) - (releaseTime(b) || Infinity) || 0;
    return newestFirst;
  });
  return { tracks: sorted.slice(offset, end), hasMore: end < sorted.length };
}

function catalogArtistSongs(id: string, country: string) {
  return cachedCatalogSnapshot(`artist-songs:${country}:${id}`, CACHE_TTL_MS.artist, () => lookupArtistSongs(id, country));
}

interface QueueRefill {
  excludedIds: ReadonlySet<string>;
  query?: string;
}

export async function relatedCatalogTracks(seed: Track, country = 'us', refill?: QueueRefill) {
  const genre = seed.genre;
  const genreLimit = refill ? 150 : 30;
  const genreCacheKey = refill ? 'queue-genre' : 'radio-genre';
  const query = refill?.query;
  const [artist, similarGenre, searchMatches] = await Promise.all([
    seed.artistId ? catalogArtistSongs(seed.artistId, country) : [],
    genre ? cachedCatalogSnapshot(`${genreCacheKey}:${country}:${genre}`, CACHE_TTL_MS.charts,
      () => searchTracks(genre, genreLimit, country)) : [],
    query ? cachedSource(`queue-search:${country}:${query}`, CACHE_TTL_MS.search,
      () => searchTracks(query, 50, country)) : [],
  ]);
  if (!refill && !artist && !similarGenre) return null;

  const genreKey = genre ? genreSlugForName(genre) : null;
  const genreMatches = (track: Track) => genreKey !== null && track.genre && genreSlugForName(track.genre) === genreKey;
  const isAvailable = (track: Track) => track.id !== seed.id && track.previewUrl && !refill?.excludedIds.has(track.id);
  const byArtist = (artist ?? []).filter((track) => track.artistId === seed.artistId && (!refill || isAvailable(track)));
  const sameAlbum = byArtist.filter((track) => seed.albumId ? track.albumId === seed.albumId : seed.albumTitle && track.albumTitle === seed.albumTitle);
  const byGenre = (similarGenre ?? []).filter(genreMatches);
  const candidates = [
    ...(searchMatches ?? []),
    ...sameAlbum.slice(0, 4), ...byArtist.filter(genreMatches).slice(0, 6),
    ...byGenre, ...byArtist, ...(refill ? [] : similarGenre ?? []),
  ];
  const unique = new Map<string, Track>();
  for (const track of candidates) {
    if (isAvailable(track) && !unique.has(track.id)) unique.set(track.id, track);
  }
  const complete = artist !== null && similarGenre !== null && searchMatches !== null;
  if (refill && unique.size === 0 && !complete) return null;
  return { tracks: [...unique.values()].slice(0, refill ? 8 : 30), complete };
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
