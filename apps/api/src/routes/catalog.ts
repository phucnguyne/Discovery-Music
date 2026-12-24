// apps/api/src/routes/catalog.ts
import { Hono, type Context } from 'hono';
import type { ApiResult, ArtistProfile, SearchResults, Track } from '@music/types';
import {
  searchQuerySchema,
  searchTracksQuerySchema,
  artistTracksQuerySchema,
  genreSlugSchema,
  artistIdSchema,
  artistNameSchema,
  albumIdSchema,
  trackIdSchema,
} from '@music/validation';
import { CACHE_TTL_MS } from '@music/config';
import { cached } from '../lib/cache.js';
import { findGenre } from '../lib/genres.js';
import * as itunes from '../lib/itunes-provider.js';
import { withinRateLimit, clientIp } from '../lib/rate-limit.js';

export const catalog = new Hono();

catalog.use('*', async (c, next) => {
  if (!(await withinRateLimit(`catalog:${clientIp(c)}`, 120, 60 * 1000))) {
    return c.json(fail('too many requests, try again shortly'), 429);
  }
  await next();
});

function ok<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}

function fail(error: string): ApiResult<never> {
  return { ok: false, error };
}

function searchUnavailable(c: Context) {
  c.header('Cache-Control', 'no-store');
  return c.json(fail('Music search is temporarily unavailable. Please try again.'), 503);
}

function catalogUnavailable(c: Context) {
  c.header('Cache-Control', 'no-store');
  return c.json(fail('The music catalog is temporarily unavailable. Please try again.'), 503);
}

const genreTrackRequests = new Map<string, Promise<Track[] | null>>();

async function loadGenreTrackPage({ slug, terms }: { slug: string; terms: string[] }, offset: number) {
  const request = genreTrackRequests.get(slug) ??
    cached(`genre-tracks:${slug}`, CACHE_TTL_MS.charts, () => itunes.searchTracksByTerms(terms))
      .finally(() => genreTrackRequests.delete(slug));
  genreTrackRequests.set(slug, request);

  const tracks = (await request) ?? [];
  const end = offset + 10;
  return { tracks: tracks.slice(offset, end), hasMore: tracks.length > end };
}

/** Catalog responses are public and can be cached at Vercel's CDN. Cache
 * tags let operators invalidate stale provider data without waiting for TTL. */
function setCacheHeader(c: Context, ttlMs: number, tags: string[] = ['catalog']) {
  const seconds = Math.floor(ttlMs / 1000);
  const staleSeconds = Math.max(seconds * 4, 3600);
  c.header('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${staleSeconds}`);
  c.header('Vercel-CDN-Cache-Control', `public, s-maxage=${seconds}, stale-while-revalidate=${staleSeconds}`);
  c.header('Vercel-Cache-Tag', tags.join(','));
}

// GET /catalog/search?q=...
catalog.get('/search', async (c) => {
  if (!(await withinRateLimit(`search:${clientIp(c)}`, 60, 60 * 1000))) {
    return c.json(fail('too many searches, slow down a moment'), 429);
  }

  const parsed = searchQuerySchema.safeParse({ q: c.req.query('q') });
  if (!parsed.success) {
    return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid query'), 400);
  }
  const { q } = parsed.data;

  const results = await cached<SearchResults | null>(`search:${q}`, CACHE_TTL_MS.search, async () => {
    const [tracks, albums, artists] = await Promise.all([
      itunes.searchTracks(q, 16),
      itunes.searchAlbums(q, 8),
      itunes.searchArtists(q, 6),
    ]);
    return tracks && albums && artists ? { tracks, albums, artists } : null;
  });

  if (!results) return searchUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.search, ['catalog-search']);
  return c.json(ok(results));
});

// GET /catalog/search/tracks?q=...&offset=10
catalog.get('/search/tracks', async (c) => {
  if (!(await withinRateLimit(`search:${clientIp(c)}`, 60, 60 * 1000))) {
    return c.json(fail('too many searches, slow down a moment'), 429);
  }

  const parsed = searchTracksQuerySchema.safeParse({
    q: c.req.query('q'),
    offset: c.req.query('offset') ?? '0',
  });
  if (!parsed.success) {
    return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid query'), 400);
  }
  const { q, offset } = parsed.data;
  const result = await cached(`search-tracks:${q}:${offset}`, CACHE_TTL_MS.search, () =>
    itunes.searchTracksPage(q, offset, 10),
  );

  if (!result) return searchUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.search, ['catalog-search']);
  return c.json(ok(result));
});

// GET /catalog/charts/trending?country=us
catalog.get('/charts/trending', async (c) => {
  const country = c.req.query('country') ?? 'us';
  if (!/^[a-z]{2}$/i.test(country)) return c.json(fail('invalid country code'), 400);
  const countryCode = country.toLowerCase();
  const tracks = await cached(`charts:trending:${countryCode}`, CACHE_TTL_MS.charts, () =>
    itunes.fetchTopSongs(countryCode, 10),
  );
  if (!tracks) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-charts', `charts-trending-${countryCode}`]);
  return c.json(ok(tracks));
});

// GET /catalog/charts/new-releases?country=us
catalog.get('/charts/new-releases', async (c) => {
  const country = c.req.query('country') ?? 'us';
  if (!/^[a-z]{2}$/i.test(country)) return c.json(fail('invalid country code'), 400);
  const countryCode = country.toLowerCase();
  const albums = await cached(`charts:new-releases:${countryCode}`, CACHE_TTL_MS.charts, () =>
    itunes.fetchTopAlbums(countryCode, 10),
  );
  if (!albums) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-charts', `charts-new-releases-${countryCode}`]);
  return c.json(ok(albums));
});

catalog.get('/tracks/:id', async (c) => {
  const parsed = trackIdSchema.safeParse({ id: c.req.param('id') });
  if (!parsed.success) return c.json(fail('invalid track id'), 400);
  const { id } = parsed.data;

  const tracks = await cached(`track:${id}`, CACHE_TTL_MS.artist, () => itunes.lookupTracks([id]));
  if (!tracks) return catalogUnavailable(c);

  const track = tracks.find((result) => result.id === id);
  if (!track) return c.json(fail('track not found'), 404);

  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-tracks', `track-${id}`]);
  return c.json(ok(track));
});

// GET /catalog/genres/:slug
catalog.get('/genres/:slug/tracks', async (c) => {
  if (!(await withinRateLimit(`search:${clientIp(c)}`, 60, 60 * 1000))) {
    return c.json(fail('too many searches, slow down a moment'), 429);
  }

  const parsedGenre = genreSlugSchema.safeParse({ slug: c.req.param('slug') });
  const parsedQuery = artistTracksQuerySchema.safeParse({
    offset: c.req.query('offset') ?? '0',
  });
  if (!parsedGenre.success) return c.json(fail('invalid genre'), 400);
  if (!parsedQuery.success) {
    return c.json(fail(parsedQuery.error.issues[0]?.message ?? 'invalid offset'), 400);
  }

  const genre = findGenre(parsedGenre.data.slug);
  if (!genre) return c.json(fail('unknown genre'), 404);
  const { offset } = parsedQuery.data;
  const page = await loadGenreTrackPage(genre, offset);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-genres', `genre-${genre.slug}`]);
  return c.json(ok(page));
});

catalog.get('/genres/:slug', async (c) => {
  const parsed = genreSlugSchema.safeParse({ slug: c.req.param('slug') });
  if (!parsed.success) return c.json(fail('invalid genre'), 400);

  const genre = findGenre(parsed.data.slug);
  if (!genre) return c.json(fail('unknown genre'), 404);

  const [page, albums] = await Promise.all([
    loadGenreTrackPage(genre, 0),
    cached(`genre-albums:${genre.slug}`, CACHE_TTL_MS.charts, () => itunes.searchAlbums(genre.terms[0], 8)),
  ]);

  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-genres', `genre-${genre.slug}`]);
  return c.json(ok({ genre: { slug: genre.slug, label: genre.label }, ...page, albums: albums ?? [] }));
});

// GET /catalog/artists/resolve?name=...
catalog.get('/artists/resolve', async (c) => {
  const parsed = artistNameSchema.safeParse({ name: c.req.query('name') });
  if (!parsed.success) {
    return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid artist name'), 400);
  }

  const { name } = parsed.data;
  const artist = await cached(`artist-name:${name.toLocaleLowerCase()}`, CACHE_TTL_MS.artist, async () => {
    const candidates = await itunes.searchArtists(name, 20);
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase();
    return candidates?.find((candidate) => normalize(candidate.name) === normalize(name)) ?? null;
  });

  if (!artist) return c.json(fail('artist not found'), 404);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists']);
  return c.json(ok(artist));
});

// GET /catalog/artists/:id
catalog.get('/artists/:id', async (c) => {
  const parsed = artistIdSchema.safeParse({ id: c.req.param('id') });
  if (!parsed.success) return c.json(fail('invalid artist id'), 400);
  const { id } = parsed.data;

  const profile = await cached<ArtistProfile | null>(`artist:${id}`, CACHE_TTL_MS.artist, async () => {
    const [artist, albums, trackPage] = await Promise.all([
      itunes.lookupArtist(id),
      itunes.lookupArtistAlbums(id, 200),
      itunes.lookupArtistTopTracks(id, 0, 10),
    ]);
    if (!artist) return null;
    return {
      artist,
      albums,
      topTracks: trackPage.tracks,
      hasMoreTopTracks: trackPage.hasMore,
    };
  });

  if (!profile) return c.json(fail('artist not found'), 404);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists', `artist-${id}`]);
  return c.json(ok(profile));
});

// GET /catalog/artists/:id/tracks?offset=10
catalog.get('/artists/:id/tracks', async (c) => {
  const parsedId = artistIdSchema.safeParse({ id: c.req.param('id') });
  const parsedQuery = artistTracksQuerySchema.safeParse({
    offset: c.req.query('offset') ?? '0',
  });
  if (!parsedId.success) return c.json(fail('invalid artist id'), 400);
  if (!parsedQuery.success) {
    return c.json(fail(parsedQuery.error.issues[0]?.message ?? 'invalid offset'), 400);
  }

  const { id } = parsedId.data;
  const { offset } = parsedQuery.data;
  const page = await cached(`artist-tracks:${id}:${offset}`, CACHE_TTL_MS.artist, () =>
    itunes.lookupArtistTopTracks(id, offset, 10),
  );
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists', `artist-${id}`]);
  return c.json(ok(page));
});

// GET /catalog/albums/:id — an album's own info plus its full tracklist.
// This is the "New releases" cards' click target: chart albums come with
// an id but no artistId (see itunes-provider's chart mapping), so linking
// to /artist/:id isn't possible for them — this route doesn't need one.
catalog.get('/albums/:id', async (c) => {
  const parsed = albumIdSchema.safeParse({ id: c.req.param('id') });
  if (!parsed.success) return c.json(fail('invalid album id'), 400);
  const { id } = parsed.data;

  const result = await cached(`album:${id}`, CACHE_TTL_MS.artist, () => itunes.lookupAlbum(id, 200));

  if (!result) return c.json(fail('album not found'), 404);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-albums', `album-${id}`]);
  return c.json(ok(result));
});
