import { CACHE_TTL_MS } from '@music/config';
import type { Track } from '@music/types';
import { z } from 'zod';
import { cachedCatalogSnapshot } from './cache.js';

const origin = 'https://api.reccobeats.com';
const trackSchema = z.object({
  id: z.string().uuid(),
  trackTitle: z.string().min(1),
  artists: z.array(z.object({ name: z.string().min(1) })).min(1),
  durationMs: z.number().positive().nullish(),
});
const featureValue = z.number().min(0).max(1);
const featuresSchema = z.object({
  id: z.string().uuid(),
  tempo: z.number().positive(),
  energy: featureValue,
  valence: featureValue,
  danceability: featureValue,
  acousticness: featureValue,
  instrumentalness: featureValue,
});
const pageSchema = z.object({ content: z.array(z.unknown()) });
let retryAfter = 0;

type Recording = z.infer<typeof trackSchema>;
type Features = Omit<z.infer<typeof featuresSchema>, 'id'>;

export function normalizeRecordingLabel(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function matchesRecording(track: Track, recording: Recording) {
  const name = normalizeRecordingLabel(track.artistName);
  const credits = recording.artists.map(({ name }) => normalizeRecordingLabel(name)).join(' ');
  return normalizeRecordingLabel(track.title) === normalizeRecordingLabel(recording.trackTitle)
    && name === credits
    && (!track.durationMs || !recording.durationMs || Math.abs(track.durationMs - recording.durationMs) <= 7_000);
}

export function recordingDistance(a: Features, b: Features) {
  const tempo = Math.min(1, Math.abs(Math.log2(a.tempo / b.tempo)) * 2);
  return Math.sqrt(0.17 * tempo ** 2 + 0.24 * (a.energy - b.energy) ** 2 + 0.22 * (a.valence - b.valence) ** 2
    + 0.16 * (a.danceability - b.danceability) ** 2 + 0.15 * (a.acousticness - b.acousticness) ** 2
    + 0.06 * (a.instrumentalness - b.instrumentalness) ** 2);
}

async function metadata<T>(path: string, params: URLSearchParams, schema: z.ZodType<T>, signal: AbortSignal) {
  if (signal.aborted || Date.now() < retryAfter) return null;
  try {
    const response = await fetch(`${origin}${path}?${params}`, { signal, redirect: 'error' });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After')) || 60;
      retryAfter = Date.now() + Math.max(1, seconds) * 1000;
    }
    if (!response.ok) return null;
    const page = pageSchema.safeParse(await response.json());
    if (!page.success) return null;
    return page.data.content.flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return null;
  }
}

export function similarRecordings(seed: Track) {
  return cachedCatalogSnapshot(`queue-audio:${seed.id}`, CACHE_TTL_MS.artist, async () => {
    const signal = AbortSignal.timeout(3_500);
    const matches = await metadata('/v1/track/search', new URLSearchParams({ searchText: seed.title, size: '15' }), trackSchema, signal);
    if (!matches) return null;
    const seedRecording = matches.filter((track) => matchesRecording(seed, track)).sort((a, b) =>
      Math.abs((seed.durationMs ?? 0) - (a.durationMs ?? 0)) - Math.abs((seed.durationMs ?? 0) - (b.durationMs ?? 0)),
    )[0];
    if (!seedRecording) return [];

    const recommendations = await metadata('/v1/track/recommendation', new URLSearchParams({ seeds: seedRecording.id, size: '16' }), trackSchema, signal);
    if (!recommendations) return null;
    const candidates = recommendations.filter(({ id }) => id !== seedRecording.id).slice(0, 16);
    if (!candidates.length) return [];
    const ids = [seedRecording.id, ...candidates.map(({ id }) => id)];
    const features = await metadata('/v1/audio-features', new URLSearchParams(ids.map((id) => ['ids', id])), featuresSchema, signal);
    if (!features) return null;
    const byId = new Map(features.map((item) => [item.id, item]));
    const seedFeatures = byId.get(seedRecording.id);
    if (!seedFeatures) return [];
    return candidates.flatMap((recording) => {
      const candidate = byId.get(recording.id);
      return candidate ? [{ recording, distance: recordingDistance(seedFeatures, candidate) }] : [];
    }).sort((a, b) => a.distance - b.distance);
  });
}
