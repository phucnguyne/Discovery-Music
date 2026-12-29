import { CACHE_TTL_MS } from '@music/config';
import type { Genre } from '@music/types';
import { cachedCatalogSnapshot } from './cache.js';
import { searchTracksByTerms } from './itunes-provider.js';

export async function genreCatalogPage(genre: Genre & { terms: string[] }, offset: number) {
  const tracks = await cachedCatalogSnapshot(`genre-tracks:${genre.slug}`, CACHE_TTL_MS.charts, () => searchTracksByTerms(genre.terms));
  if (!tracks) return null;
  const end = offset + 10;
  return { tracks: tracks.slice(offset, end), hasMore: tracks.length > end };
}
