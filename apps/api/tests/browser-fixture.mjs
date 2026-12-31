import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { setTimeout as delay } from 'node:timers/promises';

const apiPort = Number(process.env.PORT);
const origin = `http://127.0.0.1:${apiPort}`;
const previewUrl = `${origin}/fixture/preview.wav`;
const coverUrl = `${origin}/fixture/cover.png`;
const artists = [
  { wrapperType: 'artist', artistId: 501, artistName: 'Sơn Tùng Fixture', artistLinkUrl: 'https://music.apple.com/vn/artist/fixture/501' },
  { wrapperType: 'artist', artistId: 502, artistName: 'Sơn Tùng Demo' },
];
const songs = Array.from({ length: 25 }, (_, index) => ({
  wrapperType: 'track',
  kind: 'song',
  trackId: 1000 + index,
  trackName: `Fixture Song ${index + 1}`,
  artistId: 501,
  artistName: artists[0].artistName,
  collectionName: 'Fixture Album',
  collectionId: 601,
  artworkUrl100: `${coverUrl}?song=${1000 + index}`,
  previewUrl,
  trackTimeMillis: 30_000,
  releaseDate: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  primaryGenreName: 'Pop',
}));
const discoverySongs = Array.from({ length: 6 }, (_, index) => ({
  ...songs[index], trackId: 1100 + index, trackName: `Fixture Discovery ${index + 1}`,
  artistId: 510 + index, artistName: `Fixture Artist ${index + 1}`,
  artworkUrl100: `${coverUrl}?song=${1100 + index}`,
}));
const album = {
  wrapperType: 'collection', collectionId: 601, artistId: 501,
  collectionName: 'Fixture Album', artistName: artists[0].artistName, artworkUrl100: coverUrl,
};
const compilation = { ...album, collectionId: 602, collectionName: 'Fixture Collection', artistId: 999, artistName: 'Various Artists' };
const { applyMigrations } = await import('../src/db/migrations.ts');
await applyMigrations();
const { default: app } = await import('../src/index.ts');

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const entity = url.searchParams.get('entity');
  if (url.hostname === 'api.reccobeats.com') return Response.json({ content: [] });
  if (url.hostname === 'music.apple.com') return new Response(null, { status: 503 });
  if (url.hostname === 'rss.marketingtools.apple.com') {
    return Response.json({ feed: { results: url.pathname.endsWith('/songs.json')
      ? songs.map((song) => ({ id: String(song.trackId), name: song.trackName, artistName: song.artistName, artworkUrl100: coverUrl }))
      : [album, compilation].map((item) => ({
          id: String(item.collectionId), name: item.collectionName, artistName: item.artistName, artworkUrl100: coverUrl,
        })) } });
  }
  if (url.hostname !== 'itunes.apple.com') return realFetch(input, options);
  if (url.pathname.includes('/genres')) return Response.json({ 34: { subgenres: { 14: { name: 'Pop' } } } });
  if (url.pathname === '/search') {
    const term = url.searchParams.get('term')?.toLowerCase();
    if (entity === 'song' && (term === 'pop' || term === 'pop hits') && url.searchParams.get('limit') === '80') {
      return Response.json({ results: [...songs, ...discoverySongs] });
    }
    const covers = term === 'fixture';
    const selectedSongs = songs.slice(0, Number(url.searchParams.get('limit'))).map((song) => covers ? song : { ...song, artworkUrl100: undefined });
    return Response.json({ results: entity === 'musicArtist' ? artists : entity === 'album' ? [album] : selectedSongs });
  }

  const ids = url.searchParams.get('id')?.split(',') ?? [];
  if (entity === 'song' && ids.includes('601')) return Response.json({ results: [album, ...songs] });
  if (entity === 'song' && ids.includes('602')) return Response.json({ results: [compilation] });
  const results = entity === 'musicArtist' ? artists.filter((artist) => ids.includes(String(artist.artistId)))
    : entity === 'album' ? ids.includes('501') ? [album] : []
    : entity === 'song' ? songs
    : [...songs, ...discoverySongs].filter((song) => ids.includes(String(song.trackId)));
  return Response.json({ results });
};

// A 30-second silent PCM fixture keeps the test independent of remote previews.
const sampleRate = 8000;
const wave = Buffer.alloc(44 + 30 * sampleRate * 2);
wave.write('RIFF', 0);
wave.writeUInt32LE(wave.length - 8, 4);
wave.write('WAVEfmt ', 8);
wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20);
wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(sampleRate, 24);
wave.writeUInt32LE(sampleRate * 2, 28);
wave.writeUInt16LE(2, 32);
wave.writeUInt16LE(16, 34);
wave.write('data', 36);
wave.writeUInt32LE(wave.length - 44, 40);
const fixture = new Hono();
const slowHomeRequests = new Set();
fixture.post('/fixture/slow-home', (c) => {
  slowHomeRequests.add('/catalog/charts/trending');
  slowHomeRequests.add('/catalog/charts/new-releases');
  return c.body(null, 204);
});
fixture.use('/catalog/charts/*', async (c, next) => {
  if (slowHomeRequests.delete(c.req.path)) await delay(3_000);
  await next();
});
fixture.get('/fixture/preview.wav', () => new Response(wave, { headers: { 'Content-Type': 'audio/wav' } }));
fixture.get('/fixture/cover.png', () => new Response(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMQmNAARAwQCgAdzgSBHWZqAwAAAABJRU5ErkJggg==', 'base64',
), { headers: { 'Content-Type': 'image/png' } }));
fixture.route('/', app);
serve({ fetch: fixture.fetch, port: apiPort, hostname: '127.0.0.1' });
