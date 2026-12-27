import { CACHE_TTL_MS } from '@music/config';
import { api } from './api';

type ArtistCover = { id: string; coverUrl?: string };
const covers = new Map<string, { url?: string; expiresAt: number }>();
const pending = new Map<string, Promise<void>>();
const EMPTY_TTL_MS = 5 * 60_000;

function remember(id: string, url?: string) {
  covers.delete(id);
  covers.set(id, { url, expiresAt: Date.now() + (url ? CACHE_TTL_MS.artist : EMPTY_TTL_MS) });
  if (covers.size > 256) {
    const oldest = covers.keys().next().value;
    if (oldest) covers.delete(oldest);
  }
}

export async function resolveArtistArtwork(artists: ArtistCover[]) {
  const ids = [...new Set(artists.map(({ id }) => id))];
  const now = Date.now();
  for (const { id, coverUrl } of artists) {
    const previous = covers.get(id);
    if (coverUrl && (!previous?.url || previous.expiresAt <= now)) remember(id, coverUrl);
  }
  const missing = ids.filter((id) => /^\d{1,20}$/.test(id) && (covers.get(id)?.expiresAt ?? 0) <= now && !pending.has(id));
  for (let i = 0; i < missing.length; i += 6) {
    const batch = missing.slice(i, i + 6).sort();
    const request = api.artistArtwork(batch, AbortSignal.timeout(4_000)).then((artwork) => {
      for (const id of batch) {
        if (!covers.get(id)?.url || (covers.get(id)?.expiresAt ?? 0) <= now) remember(id, artwork[id]);
      }
    }).catch(() => {
      // A failed request can be retried when the search results next appear.
    }).finally(() => {
      for (const id of batch) pending.delete(id);
    });
    for (const id of batch) pending.set(id, request);
  }
  await Promise.all(ids.map((id) => pending.get(id)));
  return new Map(ids.map((id) => {
    const cover = covers.get(id);
    return [id, cover && cover.expiresAt > Date.now() ? cover.url : undefined] as const;
  }));
}
