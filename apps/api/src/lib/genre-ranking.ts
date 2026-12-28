import { and, count, countDistinct, desc, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { CACHE_TTL_MS } from '@music/config';
import { GENRES, type Genre, type GenrePeriod, type GenreTrack } from '@music/types';
import { db } from '../db/client.js';
import { listeningEvents, listeningGenreKey } from '../db/schema.js';
import { cached, cachedCatalogSnapshot, cachedSource } from './cache.js';
import { GENRE_SLUG_ALIASES, genreNameKey, genreSlugForName, listGenres } from './genres.js';
import { lookupTracks, searchTracksByTerms } from './itunes-provider.js';
import { timeDependency } from './request-timing.js';

export const GENRE_RANKING_TTL_MS = 60_000;
export const FEATURED_GENRES_TTL_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const METADATA_BATCH_SIZE = 50;
const GENRE_PAGE_SIZE = 10;

const aliases = Object.entries(GENRE_SLUG_ALIASES).map(([name, slug]) => sql`when ${name} then ${slug}`);
const genreKey = sql<string>`case ${listeningGenreKey} ${sql.join(aliases, sql` `)} else ${listeningGenreKey} end`;

function genreKeysForRanking(label: string) {
  const keys = new Set([genreSlugForName(label), genreNameKey(label)]);
  return [...new Set([...keys, ...Object.keys(GENRE_SLUG_ALIASES)])].filter((key) =>
    keys.has(Object.hasOwn(GENRE_SLUG_ALIASES, key) ? GENRE_SLUG_ALIASES[key] : key));
}

export async function featuredGenres(): Promise<Genre[]> {
  const [catalog, ranked] = await Promise.all([
    listGenres(),
    cached('featured-genres:month', FEATURED_GENRES_TTL_MS, async () => {
      const recent = db.select({ slug: genreKey.as('genre_slug'), userId: listeningEvents.userId })
        .from(listeningEvents)
        .where(and(isNotNull(listeningEvents.genre), gte(listeningEvents.playedAt, new Date(Date.now() - 30 * DAY_MS))))
        .as('recent');
      return timeDependency('postgres', () => db.select({ slug: recent.slug, listeners: countDistinct(recent.userId) })
        .from(recent)
        .groupBy(recent.slug)
        .orderBy(desc(countDistinct(recent.userId)), desc(count()), recent.slug));
    }),
  ]);

  const bySlug = new Map(catalog.genres.map((genre) => [genre.slug, genre]));
  const ordered = ranked.flatMap(({ slug }) => {
    const genre = bySlug.get(genreSlugForName(slug));
    return genre ? [genre] : [];
  });
  return [...new Map([...ordered, ...GENRES].map((genre) => [genre.slug, genre])).values()].slice(0, 6);
}

function catalogTracks(genre: Genre & { terms: string[] }) {
  return cachedCatalogSnapshot(`genre-tracks:${genre.slug}`, CACHE_TTL_MS.charts, () => searchTracksByTerms(genre.terms));
}

async function rankTracks(genre: Genre & { terms: string[] }, period: GenrePeriod) {
  const tracks = await catalogTracks(genre);
  if (!tracks) return null;

  const ranked = await cached(`genre-rank:${genre.slug}:${period}`, GENRE_RANKING_TTL_MS, async (): Promise<GenreTrack[]> => {
    // Count recorded signed-in starts, including repeat plays, in rolling UTC windows.
    const cutoff = period === 'all' ? undefined : new Date(Date.now() - (period === 'week' ? 7 : 30) * DAY_MS);
    const metadata = new Map(tracks.map((track) => [track.id, track]));
    const counts = await timeDependency('postgres', () => db
      .select({ id: listeningEvents.trackId, plays: count() })
      .from(listeningEvents)
      .where(and(
        isNotNull(listeningEvents.trackId),
        or(
          inArray(listeningEvents.trackId, [...metadata.keys()]),
          inArray(listeningGenreKey, genreKeysForRanking(genre.label)),
        ),
        cutoff ? gte(listeningEvents.playedAt, cutoff) : undefined,
      ))
      .groupBy(listeningEvents.trackId)
      .orderBy(desc(count()), listeningEvents.trackId));

    // Include tracks reached from other pages, with Apple metadata verified in one lookup.
    const missingIds = counts.flatMap(({ id }) => id && /^\d{1,20}$/.test(id) && !metadata.has(id) ? [id] : [])
      .slice(0, METADATA_BATCH_SIZE).sort();
    if (missingIds.length > 0) {
      const additionalTracks = await cachedSource(`genre-rank-metadata:${missingIds.join(',')}`, CACHE_TTL_MS.artist, () => lookupTracks(missingIds));
      for (const track of additionalTracks ?? []) {
        if (track.genre && genreSlugForName(track.genre) === genre.slug) metadata.set(track.id, track);
      }
    }

    const playsById = new Map(counts.map(({ id, plays }) => [id, plays]));
    return [...metadata.values()]
      .map((track) => ({ ...track, playCount: playsById.get(track.id) ?? 0 }))
      .sort((a, b) => b.playCount - a.playCount);
  }).catch(() => null);

  return {
    tracks: ranked ?? tracks.map((track) => ({ ...track, playCount: 0 })),
    rankingAvailable: ranked !== null,
  };
}

export async function genreTrackPage(genre: Genre & { terms: string[] }, period: GenrePeriod, offset: number) {
  const ranking = await rankTracks(genre, period);
  if (!ranking) return null;

  const end = offset + GENRE_PAGE_SIZE;
  return {
    tracks: ranking.tracks.slice(offset, end),
    hasMore: ranking.tracks.length > end,
    rankingAvailable: ranking.rankingAvailable,
  };
}

export async function genreCatalogPage(genre: Genre & { terms: string[] }, offset: number) {
  const tracks = await catalogTracks(genre);
  if (!tracks) return null;

  const end = offset + GENRE_PAGE_SIZE;
  return { tracks: tracks.slice(offset, end), hasMore: tracks.length > end };
}
