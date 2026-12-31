import assert from 'node:assert/strict';
import test from 'node:test';
import { musicChartQuerySchema, trackIdSchema } from '@music/validation';
import { rankQueueRecommendations } from '../src/lib/queue-recommendations.ts';
import { recordingDistance } from '../src/lib/recording-similarity.ts';

const song = (id, artistId, extra = {}) => ({
  id, title: `Song ${id}`, artistId, artistName: `Artist ${artistId}`, genre: 'Rock',
  previewUrl: 'https://example.test/fixture.wav', ...extra,
});
const seed = song('100', '1');
const options = (recentArtistIds = [], excludedIds = []) => ({ recentArtistIds, excludedIds: new Set(excludedIds) });

test('uses only matching genre when acoustic metadata is unavailable', () => {
  const tracks = rankQueueRecommendations(seed, [
    song('201', '2'), song('202', '2'),
    song('203', '3', { genre: 'Alternative' }), song('204', '4', { genre: 'Classical' }), song('205', '5'),
  ], options());
  assert.deepEqual(tracks.map(({ id }) => id), ['201', '205', '202']);
});

test('uses artist variety to break equal style matches and caps consecutive tracks', () => {
  const tracks = rankQueueRecommendations(seed, [song('201', '2'), song('202', '3'), song('203', '2')], options(['3', '2']));
  assert.deepEqual(tracks.map(({ id }) => id), ['202', '201', '203']);
  assert.deepEqual(rankQueueRecommendations(seed, [song('201', '2')], options(['2', '2'])), []);
});

test('ranks measured sound ahead of title labels and artist and rejects distant candidates', () => {
  const reference = { tempo: 112, energy: 0.63, valence: 0.49, danceability: 0.51, acousticness: 0.23, instrumentalness: 0 };
  const remix = { ...reference, tempo: 108, valence: 0.41 };
  const unplugged = { ...reference, tempo: 62, energy: 0.1, valence: 0.2, acousticness: 0.9 };
  const scores = new Map([['201', recordingDistance(reference, remix)], ['202', recordingDistance(reference, unplugged)]]);
  assert.equal(recordingDistance(reference, reference), 0);
  const tracks = rankQueueRecommendations({ ...seed, title: 'Seed (Acoustic)' }, [
    song('202', '1', { title: 'Song (Unplugged)' }),
    song('201', '2', { title: 'Song (Club Mix)', genre: 'Alternative' }),
    song('203', '3'),
  ], options(['1']), scores);
  assert.deepEqual(tracks.map(({ id }) => id), ['201']);
});

test('omits played, removed, duplicate and non-playable tracks and caps repeated artists', () => {
  const pool = [
    song('201', '2'), song('202', '3'), song('202', '3'), song('203', '3', { previewUrl: undefined }),
    song('204', '3'), song('205', '3'), song('206', '4'), song('207', '4'), song('208', '2'),
  ];
  const tracks = rankQueueRecommendations(seed, pool, options([], ['201', '206']));
  assert.deepEqual(tracks.map(({ id }) => id), ['202', '207', '208', '204']);
});

test('handles a missing genre and removes another catalog copy of the same recording', () => {
  assert.deepEqual(rankQueueRecommendations({ ...seed, genre: undefined }, [song('200', '2')], options()), []);
  assert.deepEqual(rankQueueRecommendations(seed, [song('201', '99', { artistName: seed.artistName, title: seed.title })], options()), []);
});

test('validates numeric track IDs, storefront and chart page boundaries', () => {
  assert.equal(trackIdSchema.safeParse({ id: '' }).success, false);
  assert.equal(trackIdSchema.safeParse({ id: '100' }).success, true);
  assert.equal(trackIdSchema.safeParse({ id: 'x100' }).success, false);
  assert.equal(musicChartQuerySchema.safeParse({ country: 'VN', offset: 20 }).success, true);
  assert.equal(musicChartQuerySchema.safeParse({ country: 'zz', offset: 20 }).success, false);
  assert.equal(musicChartQuerySchema.safeParse({ country: 'vn', offset: 21 }).success, false);
});
