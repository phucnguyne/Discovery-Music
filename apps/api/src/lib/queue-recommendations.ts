import { CACHE_TTL_MS } from '@music/config';
import type { Track } from '@music/types';
import { cachedCatalogSnapshot } from './cache.js';
import { discoveryGenreTerms, genreSlugForName } from './genres.js';
import { searchTracks } from './itunes-provider.js';
import { matchesRecording, normalizeRecordingLabel as normalize, similarRecordings } from './recording-similarity.js';

export interface QueueRefill {
  excludedIds: ReadonlySet<string>;
  recentArtistIds: readonly string[];
}

const MAX_AUDIO_DISTANCE = 0.30;

export function rankQueueRecommendations(seed: Track, candidates: Track[], { excludedIds, recentArtistIds }: QueueRefill,
  audioDistances?: ReadonlyMap<string, number>) {
  const seedGenre = seed.genre && genreSlugForName(seed.genre);
  const seen = new Set([...excludedIds, seed.id]);
  const recordings = new Set([`${normalize(seed.artistName)}:${normalize(seed.title)}`]);
  const recent = new Set(recentArtistIds);
  let lastArtist = recentArtistIds.at(-1) || seed.artistId || normalize(seed.artistName);
  let streak = recentArtistIds.at(-2) === lastArtist ? 2 : 1;

  const available = candidates.flatMap((track, order) => {
    if (!track.previewUrl || seen.has(track.id)) return [];
    const sameGenre = Boolean(seedGenre && track.genre && genreSlugForName(track.genre) === seedGenre);
    const audioDistance = audioDistances?.get(track.id);
    if (audioDistances ? audioDistance === undefined || audioDistance > MAX_AUDIO_DISTANCE : !sameGenre) return [];
    const artistName = normalize(track.artistName);
    const recording = `${artistName}:${normalize(track.title)}`;
    if (!artistName || recordings.has(recording)) return [];
    seen.add(track.id);
    recordings.add(recording);
    const distance = (audioDistance ?? 0) + (sameGenre ? 0 : 0.02);
    return [{ track, artist: track.artistId || artistName, distance, order }];
  });

  const results: Track[] = [];
  const used = new Map<string, number>();
  const artistPenalty = (artist: string) => (used.get(artist) ?? 0) * 4 + Number(artist === lastArtist) * 2 + Number(recent.has(artist));
  while (results.length < 8) {
    available.sort((a, b) => a.distance - b.distance || artistPenalty(a.artist) - artistPenalty(b.artist) || a.order - b.order);
    const index = available.findIndex(({ artist }) => (used.get(artist) ?? 0) < 2 && (artist !== lastArtist || streak < 2));
    if (index === -1) break;
    const [{ track, artist }] = available.splice(index, 1);
    streak = artist === lastArtist ? streak + 1 : 1;
    lastArtist = artist;
    used.set(artist, (used.get(artist) ?? 0) + 1);
    results.push(track);
  }
  return results;
}

export async function queueCatalogTracks(seed: Track, country: string, refill: QueueRefill) {
  const terms = seed.genre && genreSlugForName(seed.genre) !== 'music' ? discoveryGenreTerms(seed.genre) : [];
  const [audio, sources] = await Promise.all([
    similarRecordings(seed),
    Promise.all(terms.map((term) => cachedCatalogSnapshot(`queue-discovery:${country}:${term.toLowerCase()}`, CACHE_TTL_MS.charts,
      () => searchTracks(term, 80, country)))),
  ]);
  const catalog = sources.flatMap((source) => source ?? []);
  if (audio?.length) {
    const close = audio.filter(({ distance }) => distance <= MAX_AUDIO_DISTANCE);
    const playable = close.flatMap(({ recording, distance }) => {
      const track = catalog.find((candidate) => candidate.previewUrl && matchesRecording(candidate, recording));
      return track ? [{ track, distance }] : [];
    });
    const unidentified = close.filter(({ recording }) => !catalog.some((track) => track.previewUrl && matchesRecording(track, recording))).slice(0, 4);
    const matched = await Promise.all(unidentified.map(async ({ recording, distance }) => {
      const result = await cachedCatalogSnapshot(`queue-recording:${country}:${recording.id}`, CACHE_TTL_MS.artist, async () => {
        const tracks = await searchTracks(`${recording.trackTitle} ${recording.artists[0].name}`, 8, country, 2_500);
        return tracks?.filter((track) => track.previewUrl && matchesRecording(track, recording)) ?? null;
      });
      return (result ?? []).map((track) => ({ track, distance }));
    }));
    const pool = [...playable, ...matched.flat()];
    const tracks = rankQueueRecommendations(seed, pool.map(({ track }) => track), refill,
      new Map(pool.map(({ track, distance }) => [track.id, distance])));
    if (tracks.length > 0) return tracks;
  }

  const distant = audio?.filter(({ distance }) => distance > MAX_AUDIO_DISTANCE) ?? [];
  const fallback = catalog.filter((track) => !distant.some(({ recording }) => matchesRecording(track, recording)));
  const tracks = rankQueueRecommendations(seed, fallback, refill);
  return tracks.length > 0 || sources.every((source) => source !== null) ? tracks : null;
}
