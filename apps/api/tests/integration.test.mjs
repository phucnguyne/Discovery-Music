import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const originalDirectory = process.cwd();
const migrationScript = fileURLToPath(new URL('../src/db/migrate.ts', import.meta.url));
const tsx = import.meta.resolve('tsx');
const track = {
  trackId: '101',
  title: 'Test Track',
  artistId: '7',
  artistName: 'Test Artist',
  genre: 'Rock',
};

let tempDirectory;
let client;
let app;

before(async () => {
  tempDirectory = await mkdtemp(path.join(tmpdir(), 'music-api-test-'));
  // Load the API from a temporary cwd so dotenv never reads the workspace's .env.
  process.chdir(tempDirectory);
  delete process.env.DATABASE_URL;
  process.env.PGLITE_DATA_DIR = path.join(tempDirectory, 'pglite');
  process.env.JWT_SECRET = 'integration-test-only';
  process.env.NODE_ENV = 'test';

  const migrate = () => execFileSync(process.execPath, ['--import', tsx, migrationScript], {
    stdio: 'inherit',
    timeout: 30_000,
  });
  migrate();
  migrate();

  const { db } = await import('../src/db/client.ts');
  client = db.$client;
  app = (await import('../src/index.ts')).default;
});

after(async () => {
  try {
    await client?.close();
  } finally {
    process.chdir(originalDirectory);
    if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
  }
});

async function request(method, route, status, { body, cookie } = {}) {
  const headers = new Headers();
  if (cookie) headers.set('Cookie', cookie);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await app.request(route, { method, headers, body: JSON.stringify(body) });
  const payload = await response.json();
  assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(payload)}`);
  assert.equal(payload.ok, status < 400);
  return { data: payload.data, cookies: response.headers.getSetCookie(), headers: response.headers };
}

async function signIn(email) {
  const credentials = { email, password: 'integration-password-123' };
  await request('POST', '/auth/signup', 201, { body: { ...credentials, displayName: 'Test Listener' } });
  const { cookies } = await request('POST', '/auth/login', 200, { body: credentials });
  return cookies.map((value) => value.split(';', 1)[0]).join('; ');
}

test('creates an account, signs in, and updates its profile', async () => {
  const email = 'profile@example.test';
  await request('GET', '/auth/me', 401);

  const cookie = await signIn(email);
  const profile = await request('GET', '/auth/me', 200, { cookie });
  assert.equal(profile.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(profile.data.email, email);
  assert.equal(profile.data.displayName, 'Test Listener');

  await request('PATCH', '/me', 200, { cookie, body: { displayName: 'Updated Listener' } });
  const updated = await request('GET', '/auth/me', 200, { cookie });
  assert.equal(updated.data.displayName, 'Updated Listener');
});

test('revokes access and refresh sessions on every device after a password change', async () => {
  const email = 'password-change@example.test';
  const password = 'integration-password-123';
  const newPassword = 'integration-password-changed-456';
  const cookie = await signIn(email);
  const second = await request('POST', '/auth/login', 200, { body: { email, password } });
  const secondCookies = second.cookies.map((value) => value.split(';', 1)[0]);
  const [refresh, access] = ['refresh_token=', 'access_token='].map((prefix) => secondCookies.find((value) => value.startsWith(prefix)));
  await request('GET', '/auth/me', 200, { cookie: access });
  await request('POST', '/auth/refresh', 200, { cookie: refresh });

  await request('PATCH', '/me', 401, { cookie, body: { currentPassword: 'incorrect', newPassword } });
  await request('GET', '/auth/me', 200, { cookie });
  const changed = await request('PATCH', '/me', 200, { cookie, body: { currentPassword: password, newPassword } });
  assert.equal(changed.cookies.length, 2);

  await request('GET', '/auth/me', 401, { cookie });
  await request('GET', '/auth/me', 401, { cookie: access });
  await request('POST', '/auth/refresh', 401, { cookie: refresh });
  await request('POST', '/auth/login', 401, { body: { email, password } });
  const signedIn = await request('POST', '/auth/login', 200, { body: { email, password: newPassword } });
  const session = signedIn.cookies.map((value) => value.split(';', 1)[0]).join('; ');
  assert.equal((await request('GET', '/auth/me', 200, { cookie: session })).data.email, email);
});

test('readiness distinguishes a failed database probe from liveness', async (t) => {
  const ready = await app.request('/ready');
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { ok: true, dependencies: { pglite: 'ready', redis: 'disabled' } });
  const query = t.mock.method(client, 'query', async () => { throw new Error('database unavailable'); });
  const unavailable = await app.request('/ready');
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await unavailable.json(), { ok: false, dependencies: { pglite: 'unavailable', redis: 'disabled' } });
  assert.equal((await app.request('/health')).status, 200);
  query.mock.restore();
  assert.equal((await app.request('/ready')).status, 200);
});

test('requires an external database on Vercel production', () => {
  const envModule = new URL('../src/lib/env.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, [
    '--import', tsx, '--input-type=module', '--eval', `await import(${JSON.stringify(envModule)})`,
  ], {
    cwd: tempDirectory,
    env: { ...process.env, DATABASE_URL: '', VERCEL_ENV: 'production' },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DATABASE_URL is required on Vercel production/);
});

test('persists favorites, followed artists, listening history, and playlist tracks for the account', async () => {
  const cookie = await signIn('library@example.test');
  await request('GET', '/me/favorites', 401);
  await request('POST', '/me/favorites', 201, { cookie, body: track });
  const favorites = await request('GET', '/me/favorites', 200, { cookie });
  assert.equal(favorites.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(favorites.data.map(({ id }) => id), [track.trackId]);

  await request('POST', '/me/following', 201, {
    cookie,
    body: { artistId: track.artistId, name: track.artistName },
  });
  const following = await request('GET', '/me/following', 200, { cookie });
  assert.deepEqual(following.data.map(({ id }) => id), [track.artistId]);

  await request('POST', '/me/listening-events', 201, { cookie, body: track });
  const history = await request('GET', '/me/recently-played', 200, { cookie });
  assert.deepEqual(history.data.map(({ id }) => id), [track.trackId]);

  const playlist = await request('POST', '/me/playlists', 201, { cookie, body: { name: 'Road Trip', track } });
  const playlistRoute = `/me/playlists/${playlist.data.id}`;
  await request('POST', `${playlistRoute}/tracks`, 201, { cookie, body: track });
  const detail = await request('GET', playlistRoute, 200, { cookie });
  assert.equal(detail.data.playlist.name, 'Road Trip');
  assert.deepEqual(detail.data.tracks.map(({ id }) => id), [track.trackId]);

  await request('DELETE', `${playlistRoute}/tracks/${track.trackId}`, 409, { cookie });
  await request('POST', `${playlistRoute}/tracks`, 201, { cookie, body: { ...track, trackId: '102' } });
  await request('DELETE', `${playlistRoute}/tracks/${track.trackId}`, 200, { cookie });
  const updated = await request('GET', playlistRoute, 200, { cookie });
  assert.equal(updated.data.playlist.trackCount, 1);
});

test('paginates playlist summaries with one grouped query and exact counts', async (t) => {
  const cookie = await signIn('playlist-pages@example.test');
  const other = await signIn('other-playlist@example.test');
  const create = async (name, owner) => (await request('POST', '/me/playlists', 201, { cookie: owner, body: { name, track } })).data;
  const [one, two, three] = [await create('One', cookie), await create('Two', cookie), await create('Three', cookie)];
  await create('Other account', other);
  await client.query("UPDATE playlists SET created_at = CASE name WHEN 'One' THEN '2026-04-01T01:02:03.123001Z'::timestamptz ELSE '2026-04-01T01:02:03.123009Z'::timestamptz END WHERE id = ANY($1::uuid[])", [[one.id, two.id, three.id]]);
  const add = (id, body) => request('POST', `/me/playlists/${id}/tracks`, 201, { cookie, body });
  await add(one.id, track);
  await add(three.id, track);
  await add(three.id, { ...track, trackId: '102' });
  await add(three.id, track);

  const queries = t.mock.method(client, 'query');
  const all = await request('GET', '/me/playlists', 200, { cookie });
  assert.equal(queries.mock.callCount(), 2); // session lookup plus one playlist query
  assert.match(queries.mock.calls[1].arguments[0], /count\(.*group by/i);
  assert.deepEqual(new Map(all.data.map(({ id, trackCount }) => [id, trackCount])), new Map([[one.id, 1], [two.id, 1], [three.id, 2]]));

  const first = await request('GET', '/me/playlists?limit=1', 200, { cookie });
  const second = await request('GET', `/me/playlists?limit=1&cursor=${encodeURIComponent(first.data.nextCursor)}`, 200, { cookie });
  const third = await request('GET', `/me/playlists?limit=1&cursor=${encodeURIComponent(second.data.nextCursor)}`, 200, { cookie });
  assert.equal(third.data.nextCursor, null);
  assert.deepEqual([first, second, third].flatMap(({ data }) => data.playlists), all.data);
  await request('GET', '/me/playlists?cursor=invalid', 400, { cookie });
});

test('interleaves genre keywords and keeps each track once across pages', async (t) => {
  const previewUrl = 'https://example.test/preview.m4a';
  const trackIdsByTerm = new Map([
    ['rock music', Array.from({ length: 14 }, (_, index) => index + 1)],
    ['rock hits', [1, 101, 2, 102, 3, 103, 4, 104, 5, 105, 6, 106]],
  ]);
  const requestedTerms = [];

  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://itunes.apple.com');
    if (url.searchParams.get('entity') !== 'song') return Response.json({ results: [] });

    const term = url.searchParams.get('term');
    requestedTerms.push(term);
    const limit = Number(url.searchParams.get('limit'));
    const results = trackIdsByTerm.get(term).slice(0, limit).map((trackId) => ({
      wrapperType: 'track',
      trackId,
      trackName: `Rock Track ${trackId}`,
      artistId: 7,
      artistName: 'Test Artist',
      previewUrl,
    }));
    return Response.json({ results });
  });

  const [first, next] = await Promise.all([
    request('GET', '/catalog/genres/rock', 200),
    request('GET', '/catalog/genres/rock/tracks?offset=10', 200),
  ]);
  const firstIds = first.data.tracks.map(({ id }) => id);
  const nextIds = next.data.tracks.map(({ id }) => id);
  assert.deepEqual(firstIds, [1, 2, 101, 3, 4, 102, 5, 6, 103, 7].map(String));
  assert.ok(!first.data.tracks.some((song) => Object.hasOwn(song, 'playCount')));
  assert.deepEqual(nextIds, [8, 104, 9, 10, 105, 11, 12, 106, 13, 14].map(String));
  assert.equal(new Set([...firstIds, ...nextIds]).size, 20);
  assert.equal(first.data.tracks[0].previewUrl, previewUrl);
  assert.match(first.headers.get('Vercel-CDN-Cache-Control'), /s-maxage=[1-9]\d*/);
  assert.equal(first.headers.get('Vercel-Cache-Tag'), 'catalog-genres,genre-rock');
  assert.equal(first.data.hasMore, true);
  assert.equal(next.data.hasMore, false);

  const cachedPage = await request('GET', '/catalog/genres/rock/tracks?offset=0', 200);
  assert.deepEqual(cachedPage.data.tracks.map(({ id }) => id), firstIds);
  assert.deepEqual(requestedTerms, ['rock music', 'rock hits']);
});

test('returns genre albums when there are no songs', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input) => {
    const entity = new URL(input).searchParams.get('entity');
    const results = entity === 'album' ? [{
      wrapperType: 'collection',
      collectionId: 401,
      collectionName: 'Jazz Album',
      artistId: 7,
      artistName: 'Test Artist',
    }] : [];
    return Response.json({ results });
  });

  const genre = await request('GET', '/catalog/genres/jazz', 200);
  assert.deepEqual(genre.data.tracks, []);
  assert.equal(genre.data.hasMore, false);
  assert.deepEqual(genre.data.albums.map(({ id, title }) => ({ id, title })), [{ id: '401', title: 'Jazz Album' }]);
});

test('serves and paginates genre catalog while the listening database is unavailable', async (t) => {
  const songs = Array.from({ length: 12 }, (_, i) => ({
    wrapperType: 'track', kind: 'song', trackId: 8100 + i,
    trackName: `Classical song ${i}`, artistId: 81, artistName: 'Classical Artist',
  }));
  const query = t.mock.method(client, 'query', async () => { throw new Error('database unavailable'); });
  const apple = t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    const results = url.searchParams.get('entity') === 'album'
      ? [{ wrapperType: 'collection', collectionId: 8100, collectionName: 'Classical Album', artistId: 81, artistName: 'Classical Artist' }]
      : songs;
    return Response.json({ results });
  });

  const first = await request('GET', '/catalog/genres/classical/catalog', 200);
  const second = await request('GET', '/catalog/genres/classical/catalog?offset=10', 200);
  assert.equal(first.data.albums[0].title, 'Classical Album');
  assert.equal(first.data.albumsAvailable, true);
  assert.equal(first.data.hasMore, true);
  assert.equal(second.data.hasMore, false);
  assert.deepEqual([...first.data.tracks, ...second.data.tracks].map(({ id }) => Number(id)), songs.map(({ trackId }) => trackId));
  assert.equal(apple.mock.calls.length, 3);
  assert.equal(query.mock.calls.length, 0);
});

test('serves available genre and artist sections while slow source requests warm the cache', { timeout: 8_000 }, async (t) => {
  const slow = Promise.withResolvers();
  const artist = { wrapperType: 'artist', artistId: 4788, artistName: 'Deadline Artist' };
  const album = { wrapperType: 'collection', collectionId: 4789, collectionName: 'Deadline Album', artistId: 4788, artistName: artist.artistName };
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    const entity = url.searchParams.get('entity');
    if (entity === 'musicArtist') return Response.json({ results: [artist] });
    if (entity === 'album' && url.pathname === '/search') return Response.json({ results: [album] });
    if (entity === 'album') {
      await slow.promise;
      return Response.json({ results: [album] });
    }
    await slow.promise;
    return Response.json({ results: [{
      wrapperType: 'track', trackId: 4787, trackName: 'Deadline Track', artistId: 4788, artistName: artist.artistName,
    }] });
  });

  const genrePath = '/catalog/genres/electronic/catalog';
  const artistPath = '/catalog/artists/4788/profile';
  try {
    const [genre, profile] = await Promise.all([request('GET', genrePath, 200), request('GET', artistPath, 200)]);
    assert.equal(genre.data.tracksAvailable, false);
    assert.equal(genre.data.albums[0].title, 'Deadline Album');
    assert.equal(profile.data.albumsAvailable, false);
    assert.equal(profile.data.artist.name, 'Deadline Artist');
    for (const section of [genre, profile]) {
      assert.equal(section.headers.get('Cache-Control'), 'no-store');
      assert.equal(section.headers.get('Vercel-CDN-Cache-Control'), null);
    }
  } finally {
    slow.resolve();
  }

  const [genre, profile] = await Promise.all([request('GET', genrePath, 200), request('GET', artistPath, 200)]);
  assert.equal(genre.data.tracksAvailable, true);
  assert.equal(genre.data.tracks[0].title, 'Deadline Track');
  assert.equal(profile.data.albumsAvailable, true);
  assert.equal(profile.data.albums[0].title, 'Deadline Album');
  assert.match(genre.headers.get('Vercel-CDN-Cache-Control'), /s-maxage/);
  assert.match(profile.headers.get('Vercel-CDN-Cache-Control'), /s-maxage/);
});

test('reports an upstream 503 for search and track pages, then serves a retry', async (t) => {
  let available = false;
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    const entity = url.searchParams.get('entity');
    if (!available && (entity === 'album' || url.searchParams.get('term') === 'unavailable-page')) {
      return new Response(null, { status: 503 });
    }
    const results = entity === 'song' ? [{
      wrapperType: 'track',
      trackId: 101,
      trackName: track.title,
      artistId: 7,
      artistName: track.artistName,
    }] : [];
    return Response.json({ results });
  });

  const search = '/catalog/search?q=unavailable-albums';
  const tracks = '/catalog/search/tracks?q=unavailable-page';
  for (const route of [search, tracks]) {
    const response = await request('GET', route, 503);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }

  available = true;
  const retriedSearch = await request('GET', search, 200);
  const retriedTracks = await request('GET', tracks, 200);
  assert.deepEqual(retriedSearch.data.tracks.map(({ id }) => id), [track.trackId]);
  assert.deepEqual(retriedTracks.data.tracks.map(({ id }) => id), [track.trackId]);
});

test('separates an album lookup outage from a missing catalog item', async (t) => {
  let available = false;
  t.mock.method(globalThis, 'fetch', async (input) => {
    if (!available) return new Response(null, { status: 503 });
    return Response.json({ results: new URL(input).searchParams.get('id') === '7045' ? [{
      wrapperType: 'collection',
      collectionId: 7045,
      collectionName: 'Recovered Album',
      artistName: 'Various Artists',
    }] : [] });
  });
  const unavailable = await request('GET', '/catalog/albums/7045', 503);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  available = true;
  const recovered = await request('GET', '/catalog/albums/7045', 200);
  assert.equal(recovered.data.album.title, 'Recovered Album');
  assert.equal(recovered.data.album.artistId, '');
  await request('GET', '/catalog/albums/7046', 404);
});

test('reports an upstream timeout for search and track pages', { timeout: 10_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', (_input, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  );

  const responses = await Promise.all([
    request('GET', '/catalog/search?q=timed-out-search', 503),
    request('GET', '/catalog/search/tracks?q=timed-out-search&offset=10', 503),
  ]);
  for (const response of responses) {
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});

test('returns successful empty results when Apple finds no matches', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [] }));

  const search = await request('GET', '/catalog/search?q=genuinely-empty', 200);
  assert.deepEqual(search.data, { tracks: [], albums: [], artists: [] });

  const tracks = await request('GET', '/catalog/search/tracks?q=genuinely-empty&offset=10', 200);
  assert.deepEqual(tracks.data, { tracks: [], hasMore: false });
});

test('loads chart metadata in one ID lookup and skips unused album track lookups', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname.endsWith('/songs.json')) {
      return Response.json({ feed: { results: [{ id: '501', name: 'First', artistName: 'Artist' }, { id: '502', name: 'Second', artistName: 'Artist' }] } });
    }
    if (url.pathname.endsWith('/albums.json')) {
      return Response.json({ feed: { results: [{ id: '601', name: 'New Album', artistName: 'Artist' }] } });
    }
    assert.equal(url.pathname, '/lookup');
    return Response.json({ results: [502, 501].map((trackId) => ({
      wrapperType: 'track',
      kind: 'song',
      trackId,
      artistId: 7,
      artistName: 'Artist',
      trackName: trackId === 501 ? 'First' : 'Second',
      trackTimeMillis: 180_000,
      previewUrl: trackId === 502 ? 'https://example.test/preview' : undefined,
    })) });
  });

  const songs = await request('GET', '/catalog/charts/trending?country=gb', 200);
  const chart = await request('GET', '/catalog/charts/trending?country=gb&order=chart', 200);
  const albums = await request('GET', '/catalog/charts/new-releases?country=gb', 200);
  assert.deepEqual(songs.data.map(({ id }) => id), ['502', '501']);
  assert.deepEqual(chart.data.map(({ id }) => id), ['501', '502']);
  assert.deepEqual(albums.data.map(({ id }) => id), ['601']);
  assert.equal(requests.length, 3);
  assert.equal(requests[1].searchParams.get('id'), '501,502');
  assert.equal(requests[1].searchParams.get('country'), 'gb');
});

test('caches successful track details and distinguishes upstream failures from missing tracks', async (t) => {
  const lookup = t.mock.method(globalThis, 'fetch', async (input) => {
    const id = new URL(input).searchParams.get('id');
    if (id === '701') return new Response(null, { status: 503 });
    if (id === '702') return Response.json({ results: [] });
    return Response.json({ results: [{
      wrapperType: 'track',
      kind: 'song',
      trackId: 703,
      trackName: 'Track detail',
      artistId: 7,
      artistName: 'Artist',
      collectionId: 8,
    }] });
  });

  const unavailable = await request('GET', '/catalog/tracks/701', 503);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  await request('GET', '/catalog/tracks/702', 404);
  await request('GET', '/catalog/tracks/invalid', 400);

  const detail = await request('GET', '/catalog/tracks/703', 200);
  assert.equal(detail.data.albumId, '8');
  assert.equal(detail.headers.get('Vercel-Cache-Tag'), 'catalog-tracks,track-703');
  await request('GET', '/catalog/tracks/703', 200);
  assert.equal(lookup.mock.callCount(), 3);
});

test('serves artist suggestions and reuses song and artist results on full search', async (t) => {
  const entities = [];
  const artworkUrl100 = 'https://example.test/art/100x100bb.jpg';
  t.mock.method(globalThis, 'fetch', async (input) => {
    const entity = new URL(input).searchParams.get('entity');
    entities.push(entity);
    if (entity === 'musicArtist') {
      return Response.json({ results: [{ wrapperType: 'artist', artistId: 39, artistName: 'Matched Artist' }] });
    }
    if (entity === 'song') {
      return Response.json({ results: [{
        wrapperType: 'track', kind: 'song', trackId: 390, trackName: 'Matched Song',
        artistId: 39, artistName: 'Matched Artist', artworkUrl100,
      }] });
    }
    return Response.json({ results: [] });
  });

  const suggestions = await request('GET', '/catalog/search/suggestions?q=Matched%20Artist', 200);
  assert.equal(suggestions.data.artists[0].name, 'Matched Artist');
  assert.match(suggestions.data.artists[0].coverUrl, /600x600bb/);
  assert.equal(suggestions.data.tracks[0].title, 'Matched Song');
  assert.deepEqual(entities, ['song', 'musicArtist']);

  await request('GET', '/catalog/search?q=matched%20%20artist', 200);
  assert.deepEqual(entities, ['song', 'musicArtist', 'album']);
});

test('lists Apple genres and paginates beyond the previous two-hundred-song limit', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/genres')) {
      return Response.json({ '34': { subgenres: { '6': { name: 'Country' }, '17': { name: 'Hip-Hop/Rap' } } } });
    }
    const term = url.searchParams.get('term');
    const start = term === 'pop hits' ? 1000 : 1200;
    const results = Array.from({ length: 200 }, (_, i) => ({
      wrapperType: 'track', kind: 'song', trackId: start + i,
      trackName: `Song ${i}`, artistId: 1, artistName: 'Artist',
    }));
    return Response.json({ results });
  });

  const list = await request('GET', '/catalog/genres', 200);
  assert.ok(list.data.some(({ slug }) => slug === 'country'));
  assert.ok(!list.data.some(({ slug }) => slug === 'hip-hop-rap'));
  const page = await request('GET', '/catalog/genres/pop/tracks?offset=200', 200);
  assert.equal(page.data.tracks.length, 10);
  assert.equal(page.data.tracks[0].id, '1100');
  assert.equal(page.data.hasMore, true);
});

test('uses Apple Music artist ranking for popular sort and keeps favorites counted per account', async (t) => {
  const older = { ...track, trackId: '901', artistId: '90' };
  const newer = { ...track, trackId: '902', artistId: '90' };
  const first = await signIn('rank-one@example.test');
  const second = await signIn('rank-two@example.test');
  await request('POST', '/me/listening-events', 201, { cookie: first, body: older });
  await request('POST', '/me/favorites', 201, { cookie: first, body: older });
  await request('POST', '/me/favorites', 201, { cookie: first, body: older });
  await request('POST', '/me/favorites', 201, { cookie: second, body: older });
  await request('POST', '/me/favorites', 201, { cookie: second, body: newer });

  const songs = [older, newer].map(({ trackId }, index) => ({
    wrapperType: 'track', kind: 'song', trackId: Number(trackId),
    trackName: index ? 'A New Song' : 'Z Old Song', artistId: 90, artistName: 'Artist',
    releaseDate: index ? '2025-01-01T00:00:00Z' : '2015-01-01T00:00:00Z',
  }));
  const topIds = ['902', '901', ...Array.from({ length: 24 }, (_, index) => String(910 + index))];
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    requested.push(url);
    if (url.origin === 'https://music.apple.com') {
      if (url.pathname === '/us/artist/artist/90/top-songs') return new Response('unavailable', { status: 503 });
      assert.equal(url.pathname, '/vn/artist/artist/90/top-songs');
      const items = topIds.map((id) => ({
        title: `Ranked song ${id}`,
        contentDescriptor: { kind: 'song', identifiers: { storeAdamID: id } },
      }));
      const payload = { data: [{ data: { sections: [{ id: '90 - top-songs', items }] } }] };
      return new Response(`<script type="application/json" id="serialized-server-data">${JSON.stringify(payload)}</script>`);
    }
    if (url.searchParams.get('entity') === 'musicArtist') {
      return Response.json({ results: [{
        wrapperType: 'artist', artistId: 90, artistName: 'Artist',
        artistLinkUrl: 'https://music.apple.com/us/artist/artist/90?uo=4',
      }] });
    }
    if (url.searchParams.get('entity') === 'album') return Response.json({ results: [] });
    return Response.json({ results: songs });
  });

  const profile = await request('GET', '/catalog/artists/90?country=vn', 200);
  const popular = await request('GET', '/catalog/artists/90/tracks?country=vn', 200);
  const more = await request('GET', '/catalog/artists/90/tracks?country=vn&offset=10', 200);
  const third = await request('GET', '/catalog/artists/90/tracks?country=vn&offset=20', 200);
  const recent = await request('GET', '/catalog/artists/90/tracks?country=vn&sort=recent', 200);
  const oldest = await request('GET', '/catalog/artists/90/tracks?country=vn&sort=oldest', 200);
  const title = await request('GET', '/catalog/artists/90/tracks?country=vn&sort=title', 200);
  assert.deepEqual(profile.data.topTracks.map(({ id }) => id), topIds.slice(0, 10));
  assert.deepEqual(popular.data.tracks.map(({ id }) => id), topIds.slice(0, 10));
  assert.deepEqual(more.data.tracks.map(({ id }) => id), topIds.slice(10, 20));
  assert.deepEqual(third.data.tracks.map(({ id }) => id), topIds.slice(20));
  assert.equal(popular.data.hasMore, true);
  assert.equal(more.data.hasMore, true);
  assert.equal(third.data.hasMore, false);
  assert.deepEqual(recent.data.tracks.map(({ id }) => id), ['902', '901']);
  assert.deepEqual(oldest.data.tracks.map(({ id }) => id), ['901', '902']);
  assert.deepEqual(title.data.tracks.map(({ id }) => id), ['902', '901']);
  assert.equal(requested.filter((url) => url.origin === 'https://music.apple.com').length, 1);
  assert.equal(requested.filter((url) => url.searchParams.get('entity') === 'musicArtist').length, 1);
  await request('GET', '/catalog/artists/90/tracks?sort=invalid', 400);

  const unavailable = await request('GET', '/catalog/artists/90', 200);
  assert.equal(unavailable.data.topTracksAvailable, false);
  assert.deepEqual(unavailable.data.topTracks, []);
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  await request('GET', '/catalog/artists/90/tracks', 503);

  const chart = await request('GET', '/catalog/charts/favorites', 200);
  assert.deepEqual(chart.data.map(({ id, title, favoriteCount }) => [id, title, favoriteCount]), [
    ['901', 'Z Old Song', 2], ['902', 'A New Song', 1],
  ]);
  assert.match(chart.headers.get('Cache-Control'), /s-maxage=60/);
});

test('serves the artist profile while Top Songs is unavailable', async (t) => {
  let requestsForSongs = 0;
  const telemetry = t.mock.method(console, 'info', () => {});
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.hostname === 'music.apple.com') {
      requestsForSongs += 1;
      return new Response(null, { status: 503 });
    }
    const results = url.searchParams.get('entity') === 'musicArtist'
      ? [{ wrapperType: 'artist', artistId: 654, artistName: 'Fixture Artist', artistLinkUrl: 'https://music.apple.com/us/artist/fixture/654' }]
      : url.searchParams.get('entity') === 'song'
        ? [{ wrapperType: 'track', trackId: 656, trackName: 'Newest Song', artistId: 654, artistName: 'Fixture Artist' }]
        : [{ wrapperType: 'collection', collectionId: 655, collectionName: 'Fixture Album', artistId: 654, artistName: 'Fixture Artist' }];
    return Response.json({ results });
  });

  const profile = await request('GET', '/catalog/artists/654/profile', 200);
  assert.equal(profile.data.artist.name, 'Fixture Artist');
  assert.equal(profile.data.albums[0].title, 'Fixture Album');
  assert.equal(requestsForSongs, 0);
  await request('GET', '/catalog/artists/654/tracks', 503);
  assert.equal(requestsForSongs, 1);
  assert.deepEqual(JSON.parse(telemetry.mock.calls[0].arguments[0]), {
    event: 'apple_top_songs', artistId: '654', storefront: 'us', outcome: 'http_error', received: 0, usable: 0,
  });
  const newest = await request('GET', '/catalog/artists/654/tracks?sort=recent', 200);
  assert.equal(newest.data.tracks[0].title, 'Newest Song');
  await request('GET', '/catalog/artists/654/profile', 200);
  assert.equal(requestsForSongs, 1);
});

test('keeps one source freshness deadline on cache hits and refreshes storefronts independently', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const country = new URL(input).pathname.split('/')[3];
    calls.push(country);
    return Response.json({ feed: { results: [{ id: '12', name: `${country}-${calls.length}`, artistName: 'Fixture Artist' }] } });
  });
  const getChart = (country) => request('GET', `/catalog/charts/rankings?kind=albums&country=${country}`, 200);
  const first = await getChart('ca');
  const fetched = first.headers.get('X-Catalog-Source-Fetched-At');
  const deadline = first.headers.get('X-Catalog-Fresh-Until');
  assert.equal(Date.parse(deadline) - Date.parse(fetched), 15 * 60_000);
  now += 10 * 60_000;
  const other = await getChart('jp');
  const hit = await getChart('ca');
  assert.deepEqual(hit.data, first.data);
  assert.equal(hit.headers.get('X-Catalog-Source-Fetched-At'), fetched);
  assert.equal(hit.headers.get('X-Catalog-Fresh-Until'), deadline);
  assert.match(hit.headers.get('Vercel-CDN-Cache-Control'), /s-maxage=300, stale-while-revalidate=0/);
  now += 5 * 60_000;
  assert.notDeepEqual((await getChart('ca')).data, first.data);
  assert.deepEqual((await getChart('jp')).data, other.data);
  assert.deepEqual(calls, ['ca', 'jp', 'ca']);
});

test('refills the queue with diverse genre matches and reuses storefront metadata', async (t) => {
  const song = (trackId, overrides = {}) => ({
    wrapperType: 'track', kind: 'song', trackId, trackName: `Fixture ${trackId}`,
    artistId: 971, artistName: 'Test Artist', primaryGenreName: 'Rock',
    previewUrl: 'https://example.test/fixture.m4a', ...overrides,
  });
  const artistSongs = Array.from({ length: 36 }, (_, index) => song(9700 + index));
  delete artistSongs[31].previewUrl;
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.hostname === 'api.reccobeats.com') return new Response(null, { status: 503 });
    requested.push(url);
    if (url.pathname === '/lookup') {
      return Response.json({ results: url.searchParams.get('entity') === 'song' ? artistSongs : [artistSongs[0]] });
    }
    const limit = Number(url.searchParams.get('limit'));
    const genreSongs = [...artistSongs.slice(0, 30), song(9750, { artistId: 972, artistName: 'First artist' }),
      song(9760, { artistId: 974, artistName: 'Jazz artist', primaryGenreName: 'Jazz' })];
    return Response.json({ results: genreSongs.slice(0, limit) });
  });

  const endpoint = '/catalog/tracks/9700/related?country=gb';
  const radio = await request('GET', endpoint, 200);
  assert.equal(radio.data.tracks.length, 30);
  assert.ok(radio.headers.has('Vercel-CDN-Cache-Control'));

  const excludedIds = artistSongs.slice(0, 31).map(({ trackId }) => String(trackId));
  const first = await request('POST', endpoint, 200, { body: { excludedIds, recentArtistIds: ['972'] } });
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(first.data.tracks.map(({ id }) => id), ['9750']);
  const second = await request('POST', endpoint, 200, { body: { excludedIds } });
  assert.deepEqual(second.data.tracks.map(({ id }) => id), ['9750']);
  assert.equal(requested.filter((url) => url.pathname === '/lookup' && url.searchParams.get('entity') === 'song').length, 1);
  assert.equal(requested.filter((url) => url.searchParams.get('limit') === '80').length, 2);
  assert.ok(requested.every((url) => url.searchParams.get('country') === 'gb'));
  await request('POST', endpoint, 400, { body: { excludedIds: ['invalid'] } });
});

test('ranks measured acoustic similarity before title labels and resolves the exact storefront recording', async (t) => {
  const song = (trackId, trackName, artistId = 951, primaryGenreName = 'Pop') => ({
    wrapperType: 'track', kind: 'song', trackId, trackName, artistId, artistName: `Artist ${artistId}`,
    primaryGenreName, trackTimeMillis: 200_000, previewUrl: 'https://example.test/fixture.wav',
  });
  const seed = song(9900, 'Fixture (Acoustic)');
  const unplugged = song(9901, 'Second (Unplugged)');
  const close = song(9902, 'Third (Club Mix)', 952, 'R&B/Soul');
  const wrongVersion = { ...close, trackId: 9904, trackTimeMillis: 252_000 };
  const fallback = song(9903, 'Fourth', 953);
  const recording = (track) => ({
    id: `95d43306-e26e-4dee-8a6a-a8bc0ff0${track.trackId}`,
    trackTitle: track.trackName, artists: [{ name: track.artistName }], durationMs: track.trackTimeMillis,
  });
  const audio = { tempo: 114, energy: 0.58, valence: 0.42, acousticness: 0.2, danceability: 0.6, instrumentalness: 0 };
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    requested.push(url);
    if (url.hostname === 'api.reccobeats.com') {
      if (url.pathname === '/v1/track/search') {
        assert.equal(url.searchParams.get('searchText'), seed.trackName);
        return Response.json({ content: [recording({ ...seed, artistName: 'A cover artist', trackId: 9920 }), recording(seed)] });
      }
      if (url.pathname === '/v1/track/recommendation') {
        assert.equal(url.searchParams.get('seeds'), recording(seed).id);
        return Response.json({ content: [recording(unplugged), recording(close)] });
      }
      assert.equal(url.pathname, '/v1/audio-features');
      assert.deepEqual(new Set(url.searchParams.getAll('ids')), new Set([seed, unplugged, close].map((track) => recording(track).id)));
      return Response.json({ content: [
        { id: recording(unplugged).id, ...audio, tempo: 58, energy: 0.14, acousticness: 0.93 },
        { id: recording(seed).id, ...audio },
        { id: recording(close).id, ...audio, tempo: 112 },
      ] });
    }
    assert.equal(url.searchParams.get('country'), 'vn');
    if (url.pathname === '/lookup') return Response.json({ results: [seed] });
    const results = url.searchParams.get('term') === `${close.trackName} ${close.artistName}`
      ? [wrongVersion, close] : [unplugged, fallback];
    return Response.json({ results });
  });

  const { data } = await request('POST', '/catalog/tracks/9900/related?country=vn', 200, {
    body: { excludedIds: ['9900'], recentArtistIds: ['951'] },
  });
  assert.deepEqual(data.tracks.map(({ id }) => id), ['9902']);
  const next = await request('POST', '/catalog/tracks/9900/related?country=vn', 200, {
    body: { excludedIds: ['9900', '9902'], recentArtistIds: ['951'] },
  });
  assert.deepEqual(next.data.tracks.map(({ id }) => id), ['9903']);
  assert.equal(requested.filter((url) => url.hostname === 'api.reccobeats.com').length, 3);
  assert.equal(requested.filter((url) => url.searchParams.get('term') === `${close.trackName} ${close.artistName}`).length, 1);
});

test('ranks plays privately, deduplicates playback retries, and recommends related unplayed songs', async (t) => {
  const cookie = await signIn('history-a@example.test');
  const other = await signIn('history-b@example.test');
  const frequent = { ...track, trackId: '981', artistId: '98', title: 'Frequent', genre: 'Funk' };
  const rare = { ...frequent, trackId: '982', title: 'Other track' };
  const event = { ...frequent, eventId: 'fd0dbf23-336d-42f8-83ef-7c901cc02301' };
  for (const body of [event, event, frequent, rare]) {
    await request('POST', '/me/listening-events', 201, { cookie, body });
  }
  await request('POST', '/me/listening-events', 201, { cookie: other, body: rare });
  await request('POST', '/me/playlists', 400, { cookie, body: { name: 'Empty playlist' } });
  const profile = await request('PATCH', '/me', 200, { cookie, body: { avatar: 'ocean' } });
  assert.equal(profile.data.avatar, 'ocean');
  await request('PATCH', '/me', 400, { cookie, body: { avatar: 'data:image/svg+xml;base64,PHN2Zz4=' } });

  const top = await request('GET', '/me/most-played', 200, { cookie });
  assert.equal(top.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(top.data.tracks.map(({ id, playCount }) => [id, playCount]), [['981', 2], ['982', 1]]);
  await request('GET', '/me/most-played', 401);

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    results: [981, 982, 983].map((trackId) => ({
      wrapperType: 'track', kind: 'song', trackId, trackName: `Funk Song ${trackId}`,
      artistId: 98, artistName: 'Test Artist', primaryGenreName: 'Funk', previewUrl: 'https://example.test/fixture.m4a',
    })),
  }));
  const recommendations = await request('GET', '/me/recommendations', 200, { cookie });
  assert.deepEqual(recommendations.data.seeds, ['Frequent']);
  assert.deepEqual(recommendations.data.tracks.map(({ id }) => id), ['983']);
  await request('GET', '/me/recommendations', 401);

  await request('DELETE', '/me/recently-played/982', 200, { cookie });
  const remaining = await request('GET', '/me/most-played', 200, { cookie });
  assert.deepEqual(remaining.data.tracks.map(({ id }) => id), ['981']);
  const otherHistory = await request('GET', '/me/recently-played', 200, { cookie: other });
  assert.deepEqual(otherHistory.data.map(({ id }) => id), ['982']);

  const featured = await request('GET', '/catalog/genres/featured', 200);
  assert.deepEqual(featured.data.map(({ slug }) => slug), ['pop', 'hip-hop', 'rnb', 'electronic', 'rock', 'indie']);
});

test('paginates regional song and album charts in provider order and ranks artists from all chart songs', async (t) => {
  const vnSongs = Array.from({ length: 25 }, (_, index) => ({
    id: String(3100 + index),
    name: `Song ${index}`,
    artistName: [0, 2, 22].includes(index) ? 'First Artist' : [1, 3, 23].includes(index) ? 'Second Artist' : `Artist ${index}`,
    artworkUrl100: 'https://example.test/100x100bb.jpg',
  }));
  const usSongs = [{ id: '4100', name: 'US First', artistName: 'US Artist' }];
  const vietnamAlbums = [
    { id: '5100', name: 'Most Played Album', artistName: 'First Artist', releaseDate: '2023-03-04' },
    { id: '5101', name: 'Most Recent Album', artistName: 'Second Artist', releaseDate: '2026-03-04' },
  ];
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    requested.push(url);
    if (url.pathname.endsWith('/songs.json')) {
      assert.match(url.pathname, /\/most-played\/100\/songs\.json$/);
      return Response.json({ feed: { results: url.pathname.includes('/vn/') ? vnSongs : usSongs } });
    }
    if (url.pathname.endsWith('/albums.json')) return Response.json({ feed: { results: vietnamAlbums } });
    assert.equal(url.pathname, '/lookup');
    const songs = url.searchParams.get('country') === 'vn' ? vnSongs : usSongs;
    const ids = url.searchParams.get('id').split(',');
    return Response.json({ results: songs.filter(({ id }) => ids.includes(id)).reverse().map(({ id, name, artistName }) => ({
      wrapperType: 'track', kind: 'song', trackId: Number(id), trackName: name, artistName,
      artistId: artistName === 'First Artist' ? 901 : 902,
    })) });
  });

  const base = '/catalog/charts/rankings';
  const first = await request('GET', `${base}?kind=songs&country=VN`, 200);
  const more = await request('GET', `${base}?kind=songs&country=vn&offset=20`, 200);
  const us = await request('GET', `${base}?kind=songs&country=us`, 200);
  assert.deepEqual(first.data.items.map(({ id }) => id), vnSongs.slice(0, 20).map(({ id }) => id));
  assert.deepEqual(more.data.items.map(({ id }) => id), vnSongs.slice(20).map(({ id }) => id));
  assert.equal(first.data.nextOffset, 20);
  assert.equal(more.data.nextOffset, null);
  assert.equal(first.data.total, 25);
  assert.equal(us.data.items[0].id, '4100');

  const albums = await request('GET', `${base}?kind=albums&country=vn`, 200);
  const recent = await request('GET', '/catalog/charts/new-releases?country=vn', 200);
  assert.deepEqual(albums.data.items.map(({ id }) => id), ['5100', '5101']);
  assert.deepEqual(recent.data.map(({ id }) => id), ['5101', '5100']);

  const artists = await request('GET', `${base}?kind=artists&country=vn`, 200);
  assert.deepEqual(artists.data.items.slice(0, 2).map(({ name, chartSongs, artistId }) => [name, chartSongs, artistId]), [
    ['First Artist', 3, '901'],
    ['Second Artist', 3, '902'],
  ]);
  assert.equal(requested.filter((url) => url.pathname.includes('/vn/') && url.pathname.endsWith('/songs.json')).length, 1);
  assert.equal(requested.filter((url) => url.pathname.endsWith('/albums.json')).length, 1);
  assert.ok(requested.filter((url) => url.pathname === '/lookup').every((url) => url.searchParams.get('id').split(',').length <= 20));
  await request('GET', `${base}?kind=songs&country=zz`, 400);
  await request('GET', `${base}?kind=songs&country=vn&offset=21`, 400);
});
