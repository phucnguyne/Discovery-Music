// apps/api/src/routes/catalog.ts
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { GENRES } from '@music/types';
import type { Album, ApiResult, Artist, Track } from '@music/types';
import {
  searchQuerySchema,
  searchTracksQuerySchema,
  artistTracksQuerySchema,
  genreSlugSchema,
  genreTracksQuerySchema,
  artistIdSchema,
  artistNameSchema,
  albumIdSchema,
  trackIdSchema,
  storefrontQuerySchema,
  musicChartQuerySchema,
} from '@music/validation';
import { CACHE_TTL_MS, catalogCacheDirectives, MAX_QUEUE_EXCLUSIONS, SOURCE_FETCHED_AT_HEADER, SOURCE_FRESH_UNTIL_HEADER } from '@music/config';
import { artistTrackPage, catalogArtist, catalogArtistAlbums, catalogArtistProfile, favoriteChart, relatedCatalogTracks, RANKING_TTL_MS } from '../lib/catalog-ranking.js';
import { queueCatalogTracks, type QueueRefill } from '../lib/queue-recommendations.js';
import { cachedCatalogSnapshot, cachedSource, catalogFreshness, withCatalogFreshness } from '../lib/cache.js';
import { settleCatalogSections } from '../lib/catalog-sections.js';
import { genreCatalogPage } from '../lib/genre-catalog.js';
import { musicChart, recentChartAlbums } from '../lib/music-charts.js';
import { findGenre, listGenres } from '../lib/genres.js';
import * as itunes from '../lib/itunes-provider.js';
import { withinRateLimit, clientIp } from '../lib/rate-limit.js';

export const catalog = new Hono<{ Variables: { catalogStartedAt: number } }>();

catalog.use('*', (_c, next) => withCatalogFreshness(next));

catalog.use('*', async (c, next) => {
  c.set('catalogStartedAt', performance.now());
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

function normalizeSearch(q: string) {
  return q.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

async function searchSongsAndArtists(q: string) {
  return Promise.all([
    cachedSource(`search:songs:${q}`, CACHE_TTL_MS.search, () => itunes.searchTracks(q, 16)),
    cachedSource(`search:artists:${q}`, CACHE_TTL_MS.search, () => itunes.searchArtists(q, 6)),
  ]);
}

function withArtistCovers(artists: Artist[], tracks: Track[], albums: Album[] = []) {
  const covers = new Map<string, string>();
  for (const item of [...tracks, ...albums]) {
    if (item.artistId && item.coverUrl && !covers.has(item.artistId)) covers.set(item.artistId, item.coverUrl);
  }
  return artists.map((artist) => ({ ...artist, coverUrl: covers.get(artist.id) }));
}

catalog.use('/search/*', limitSearch);

async function limitSearch(c: Context, next: () => Promise<void>) {
  if (!(await withinRateLimit(`search:${clientIp(c)}`, 60, 60 * 1000))) {
    return c.json(fail('too many searches, slow down a moment'), 429);
  }
  await next();
}

/** Catalog responses are public and can be cached at Vercel's CDN. Cache
 * tags let operators invalidate stale provider data without waiting for TTL. */
function setCacheHeader(c: Context, ttlMs: number, tags: string[] = ['catalog'], staleOverride?: number) {
  const seconds = Math.floor(ttlMs / 1000);
  const staleSeconds = staleOverride ?? Math.max(seconds * 4, 3600);
  const freshness = catalogFreshness();
  if (freshness) {
    c.header(SOURCE_FETCHED_AT_HEADER, new Date(freshness.sourceFetchedAt).toISOString());
    c.header(SOURCE_FRESH_UNTIL_HEADER, new Date(freshness.sourceFreshUntil).toISOString());
  }
  const directives = catalogCacheDirectives(seconds, staleSeconds, freshness?.sourceFreshUntil);
  c.header('Cache-Control', directives ? `public, max-age=0, ${directives}` : 'no-store');
  c.header('Vercel-CDN-Cache-Control', directives ? `public, ${directives}` : 'no-store');
  c.header('Vercel-Cache-Tag', tags.join(','));
}

// GET /catalog/search?q=...
catalog.get('/search', async (c) => {
  const parsed = searchQuerySchema.safeParse({ q: c.req.query('q') });
  if (!parsed.success) return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid query'), 400);
  const q = normalizeSearch(parsed.data.q);
  const [[tracks, artists], albums] = await Promise.all([
    searchSongsAndArtists(q),
    cachedSource(`search:albums:${q}`, CACHE_TTL_MS.search, () => itunes.searchAlbums(q, 8)),
  ]);

  if (!tracks || !artists || !albums) return searchUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.search, ['catalog-search']);
  return c.json(ok({ tracks, albums, artists: withArtistCovers(artists, tracks, albums) }));
});

catalog.get('/search/suggestions', async (c) => {
  const parsed = searchQuerySchema.safeParse({ q: c.req.query('q') });
  if (!parsed.success) return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid query'), 400);
  if (parsed.data.q.length < 2) return c.json(ok({ tracks: [], artists: [] }));

  const [tracks, artists] = await searchSongsAndArtists(normalizeSearch(parsed.data.q));
  if (!tracks && !artists) return searchUnavailable(c);
  if (tracks && artists) setCacheHeader(c, CACHE_TTL_MS.search, ['catalog-search']);
  else c.header('Cache-Control', 'no-store');
  return c.json(ok({
    tracks: tracks?.slice(0, 5) ?? [],
    artists: withArtistCovers(artists?.slice(0, 4) ?? [], tracks ?? []),
  }));
});

// GET /catalog/search/tracks?q=...&offset=10
catalog.get('/search/tracks', async (c) => {
  const parsed = searchTracksQuerySchema.safeParse({
    q: c.req.query('q'),
    offset: c.req.query('offset') ?? '0',
  });
  if (!parsed.success) {
    return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid query'), 400);
  }
  const { offset } = parsed.data;
  const q = normalizeSearch(parsed.data.q);
  const result = await cachedSource(`search-tracks:${q}:${offset}`, CACHE_TTL_MS.search, () =>
    itunes.searchTracksPage(q, offset, 10),
  );

  if (!result) return searchUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.search, ['catalog-search']);
  return c.json(ok(result));
});

// GET /catalog/charts/trending?country=us&order=chart
catalog.get('/charts/trending', async (c) => {
  const country = c.req.query('country') ?? 'us';
  if (!/^[a-z]{2}$/i.test(country)) return c.json(fail('invalid country code'), 400);
  const order = c.req.query('order');
  if (order !== undefined && order !== 'chart') return c.json(fail('invalid chart order'), 400);
  const countryCode = country.toLowerCase();
  const chart = await musicChart('songs', countryCode, 0);
  if (chart?.kind !== 'songs') return catalogUnavailable(c);

  let ranked = chart.items;
  if (!order) {
    const playable = chart.items.filter((track) => track.previewUrl && track.durationMs);
    ranked = [...playable, ...chart.items.filter((track) => !track.previewUrl || !track.durationMs)];
  }
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-charts', `charts-trending-${countryCode}`]);
  return c.json(ok(ranked.slice(0, 10)));
});

// GET /catalog/charts/new-releases?country=us
catalog.get('/charts/new-releases', async (c) => {
  const country = c.req.query('country') ?? 'us';
  if (!/^[a-z]{2}$/i.test(country)) return c.json(fail('invalid country code'), 400);
  const countryCode = country.toLowerCase();
  const albums = await recentChartAlbums(countryCode);
  if (!albums) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-charts', `charts-new-releases-${countryCode}`]);
  return c.json(ok(albums));
});

catalog.get('/charts/rankings', async (c) => {
  const parsed = musicChartQuerySchema.safeParse({
    kind: c.req.query('kind'),
    country: c.req.query('country'),
    offset: c.req.query('offset') ?? '0',
  });
  if (!parsed.success) return c.json(fail('invalid chart query'), 400);

  const { kind, country, offset } = parsed.data;
  const chart = await musicChart(kind, country, offset);
  if (!chart) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-charts', `charts-trending-${country}`]);
  return c.json(ok(chart));
});

catalog.get('/charts/favorites', async (c) => {
  const tracks = await favoriteChart();
  if (!tracks) return catalogUnavailable(c);
  setCacheHeader(c, RANKING_TTL_MS, ['chart-favorites'], 120);
  return c.json(ok(tracks));
});

catalog.get('/tracks/:id', async (c) => {
  const parsed = trackIdSchema.safeParse({ id: c.req.param('id') });
  if (!parsed.success) return c.json(fail('invalid track id'), 400);
  const { id } = parsed.data;

  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);
  const tracks = await cachedSource(`track:${country.data}:${id}`, CACHE_TTL_MS.artist, () => itunes.lookupTracks([id], country.data));
  if (!tracks) return catalogUnavailable(c);

  const track = tracks.find((result) => result.id === id);
  if (!track) return c.json(fail('track not found'), 404);

  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-tracks', `track-${id}`]);
  return c.json(ok(track));
});

const queueRefillSchema = z.object({
  excludedIds: z.array(trackIdSchema.shape.id).max(MAX_QUEUE_EXCLUSIONS),
  recentArtistIds: z.array(artistIdSchema.shape.id).max(5).default([]),
});

catalog.on(['GET', 'POST'], '/tracks/:id/related', async (c) => {
  const parsed = trackIdSchema.safeParse({ id: c.req.param('id') });
  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!parsed.success || !country.success) return c.json(fail('invalid song or storefront'), 400);
  let refill: QueueRefill | undefined;
  if (c.req.method === 'POST') {
    c.header('Cache-Control', 'no-store');
    const body = queueRefillSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(fail('invalid queue refill request'), 400);
    refill = { excludedIds: new Set(body.data.excludedIds), recentArtistIds: body.data.recentArtistIds };
  }
  const { id } = parsed.data;
  const tracks = await cachedSource(`track:${country.data}:${id}`, CACHE_TTL_MS.artist, () => itunes.lookupTracks([id], country.data));
  if (!tracks) return catalogUnavailable(c);
  const seed = tracks.find((track) => track.id === id);
  if (!seed) return c.json(fail('track not found'), 404);

  if (refill) {
    const recommendations = await queueCatalogTracks(seed, country.data, refill);
    return recommendations ? c.json(ok({ seed, tracks: recommendations })) : catalogUnavailable(c);
  }

  const related = await relatedCatalogTracks(seed, country.data);
  if (!related) return catalogUnavailable(c);
  if (related.complete) setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-tracks', `track-${id}`]);
  else c.header('Cache-Control', 'no-store');
  return c.json(ok({ seed, tracks: related.tracks }));
});

catalog.get('/genres', async (c) => {
  const { genres, expanded } = await listGenres();
  setCacheHeader(c, expanded ? CACHE_TTL_MS.charts : CACHE_TTL_MS.search, ['catalog-genres']);
  return c.json(ok(genres));
});

catalog.get('/genres/featured', (c) => {
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-genres']);
  return c.json(ok(GENRES.slice(0, 6)));
});

async function genreCatalog(c: Context<{ Variables: { catalogStartedAt: number } }>) {
  const parsed = genreSlugSchema.safeParse({ slug: c.req.param('slug') });
  const query = genreTracksQuerySchema.safeParse({ offset: c.req.query('offset') ?? '0' });
  if (!parsed.success || !query.success) return c.json(fail('invalid genre catalog query'), 400);

  const genre = await findGenre(parsed.data.slug);
  if (!genre) return c.json(fail('unknown genre'), 404);
  const { offset } = query.data;
  const tracks = genreCatalogPage(genre, offset);
  const { primary: page, secondary: albums } = offset === 0
    ? await settleCatalogSections(tracks, genreAlbums(genre), c.get('catalogStartedAt'))
    : { primary: await tracks, secondary: [] };

  if (!page && !albums?.length) return catalogUnavailable(c);
  if (page && albums) setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-genres', `genre-${genre.slug}`]);
  else c.header('Cache-Control', 'no-store');
  return c.json(ok({
    genre: { slug: genre.slug, label: genre.label },
    tracks: page?.tracks ?? [],
    hasMore: page?.hasMore ?? false,
    tracksAvailable: Boolean(page),
    albums: albums ?? [],
    albumsAvailable: Boolean(albums),
  }));
}
catalog.get('/genres/:slug/catalog', genreCatalog);
catalog.get('/genres/:slug', genreCatalog);

function genreAlbums(genre: { slug: string; terms: string[] }) {
  return cachedCatalogSnapshot(`genre-albums:${genre.slug}`, CACHE_TTL_MS.charts, () => itunes.searchAlbums(genre.terms[0], 8));
}

catalog.get('/genres/:slug/tracks', async (c) => {
  const slug = genreSlugSchema.safeParse({ slug: c.req.param('slug') });
  const pageQuery = genreTracksQuerySchema.safeParse({ offset: c.req.query('offset') ?? '0' });
  if (!slug.success || !pageQuery.success) return c.json(fail('invalid genre or offset'), 400);
  const genre = await findGenre(slug.data.slug);
  if (!genre) return c.json(fail('unknown genre'), 404);
  const page = await genreCatalogPage(genre, pageQuery.data.offset);
  if (!page) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.charts, ['catalog-genres', `genre-${genre.slug}`]);
  return c.json(ok(page));
});

// GET /catalog/artists/resolve?name=...
catalog.get('/artists/resolve', async (c) => {
  const parsed = artistNameSchema.safeParse({ name: c.req.query('name') });
  if (!parsed.success) {
    return c.json(fail(parsed.error.issues[0]?.message ?? 'invalid artist name'), 400);
  }

  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);
  const { name } = parsed.data;
  const artist = await cachedSource(`artist-name:${country.data}:${name.toLocaleLowerCase()}`, CACHE_TTL_MS.artist, async () => {
    const candidates = await itunes.searchArtists(name, 20, country.data);
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase();
    return candidates?.find((candidate) => normalize(candidate.name) === normalize(name)) ?? null;
  });

  if (!artist) return c.json(fail('artist not found'), 404);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists']);
  return c.json(ok(artist));
});

catalog.get('/artists/artwork', async (c) => {
  const ids = c.req.query('ids')?.split(',') ?? [];
  if (ids.length < 1 || ids.length > 6 || ids.some((id) => !/^\d{1,20}$/.test(id))) {
    return c.json(fail('provide up to six numeric artist ids'), 400);
  }
  const uniqueIds = [...new Set(ids)].sort();
  const artwork = await cachedSource(`artist-artwork:${uniqueIds.join(',')}`, CACHE_TTL_MS.artist, () => itunes.lookupArtistArtwork(uniqueIds));
  if (!artwork) return catalogUnavailable(c);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists']);
  return c.json(ok(artwork));
});

catalog.get('/artists/:id/profile', async (c) => {
  const parsed = artistIdSchema.safeParse({ id: c.req.param('id') });
  if (!parsed.success) return c.json(fail('invalid artist id'), 400);
  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);

  const { id } = parsed.data;
  const { primary: identity, secondary: albums } = await settleCatalogSections(
    catalogArtist(id, country.data).then((artist) => ({ artist })),
    catalogArtistAlbums(id, country.data),
    c.get('catalogStartedAt'),
  );
  if (!identity || identity.artist === null) return catalogUnavailable(c);
  if (!identity.artist) return c.json(fail('artist not found'), 404);
  if (albums) setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-artists', `artist-${id}`]);
  else c.header('Cache-Control', 'no-store');
  return c.json(ok({ artist: identity.artist, albums: albums ?? [], albumsAvailable: Boolean(albums) }));
});

catalog.get('/artists/:id', async (c) => {
  const parsed = artistIdSchema.safeParse({ id: c.req.param('id') });
  const query = artistTracksQuerySchema.safeParse({ offset: 0, sort: c.req.query('sort') });
  if (!parsed.success) return c.json(fail('invalid artist id'), 400);
  if (!query.success) return c.json(fail('invalid track sort'), 400);
  const { id } = parsed.data;
  const { sort } = query.data;
  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);

  const [profile, trackPage] = await Promise.all([
    catalogArtistProfile(id, country.data),
    artistTrackPage(id, sort, 0, country.data),
  ]);

  if (!profile) return catalogUnavailable(c);
  if (!profile.artist) return c.json(fail('artist not found'), 404);
  if (!trackPage && sort !== 'popular') return catalogUnavailable(c);
  if (trackPage) setArtistCache(c, id, sort);
  else c.header('Cache-Control', 'no-store');
  return c.json(ok({
    ...profile,
    topTracks: trackPage?.tracks ?? [],
    hasMoreTopTracks: trackPage?.hasMore ?? false,
    topTracksAvailable: trackPage !== null,
  }));
});

function setArtistCache(c: Context, id: string, sort: string) {
  const tags = ['catalog-artists', `artist-${id}`];
  setCacheHeader(c, sort === 'popular' ? CACHE_TTL_MS.charts : CACHE_TTL_MS.artist, tags);
}

catalog.get('/artists/:id/tracks', async (c) => {
  const parsedId = artistIdSchema.safeParse({ id: c.req.param('id') });
  const parsedQuery = artistTracksQuerySchema.safeParse({
    offset: c.req.query('offset') ?? '0',
    sort: c.req.query('sort'),
  });
  if (!parsedId.success) return c.json(fail('invalid artist id'), 400);
  if (!parsedQuery.success) return c.json(fail(parsedQuery.error.issues[0]?.message ?? 'invalid query'), 400);

  const { id } = parsedId.data;
  const { offset, sort } = parsedQuery.data;
  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);
  const page = await artistTrackPage(id, sort, offset, country.data);
  if (!page) return catalogUnavailable(c);
  setArtistCache(c, id, sort);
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

  const country = storefrontQuerySchema.safeParse(c.req.query('country'));
  if (!country.success) return c.json(fail('invalid country code'), 400);
  const result = await cachedSource(`album:${country.data}:${id}`, CACHE_TTL_MS.artist, () => itunes.lookupAlbum(id, 200, country.data));

  if (result === null) return catalogUnavailable(c);
  if (result === undefined) return c.json(fail('album not found'), 404);
  setCacheHeader(c, CACHE_TTL_MS.artist, ['catalog-albums', `album-${id}`]);
  return c.json(ok(result));
});
