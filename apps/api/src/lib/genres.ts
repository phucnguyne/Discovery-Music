// apps/api/src/lib/genres.ts
import { GENRES, type Genre } from '@music/types';
import { cachedCatalogSnapshot } from './cache.js';
import { fetchMusicGenreNames } from './itunes-provider.js';

export const GENRE_LIST_TTL_MS = 24 * 60 * 60 * 1000;

export const GENRE_SLUG_ALIASES: Record<string, string> = {
  'hip-hop-rap': 'hip-hop',
  rap: 'hip-hop',
  'hip-hop-rap-music': 'hip-hop',
  'r-b-soul': 'rnb',
  'r-b': 'rnb',
  'lo-fi': 'lofi',
  'lo-fi-chill': 'lofi',
  'k-pop': 'kpop',
};

export function genreNameKey(label: string) {
  return label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function genreSlugForName(label: string) {
  const slug = genreNameKey(label.normalize('NFKD').replace(/\p{M}/gu, ''));
  return Object.hasOwn(GENRE_SLUG_ALIASES, slug) ? GENRE_SLUG_ALIASES[slug] : slug;
}

export async function listGenres(): Promise<{ genres: Genre[]; expanded: boolean }> {
  const appleNames = await cachedCatalogSnapshot('apple-music-genre-names', GENRE_LIST_TTL_MS, fetchMusicGenreNames);
  if (!appleNames) return { genres: GENRES, expanded: false };

  const genres = new Map(GENRES.map((genre) => [genre.slug, genre]));
  for (const label of appleNames) {
    const slug = genreSlugForName(label);
    if (!slug || genres.has(slug)) continue;
    genres.set(slug, { slug, label });
  }
  return { genres: [...genres.values()], expanded: true };
}

// The iTunes Search API has no real "browse by genre" route, so each genre
// resolves to a representative search term. Swappable per-provider later.
const GENRE_TERMS: Record<string, string[]> = {
  pop: ['pop hits', 'pop music'],
  'hip-hop': ['hip hop rap', 'hip-hop', 'rap music'],
  rnb: ['r&b soul', 'rnb soul', 'soul music'],
  electronic: ['electronic dance', 'electronic music', 'dance music'],
  rock: ['rock music', 'rock hits'],
  indie: ['indie music', 'indie folk', 'indie rock'],
  lofi: ['lofi chill beats', 'lo-fi beats', 'chill beats'],
  kpop: ['k-pop', 'kpop'],
  jazz: ['jazz music', 'jazz'],
  classical: ['classical piano', 'classical music'],
};

export function discoveryGenreTerms(label: string) {
  const slug = genreSlugForName(label);
  return Object.hasOwn(GENRE_TERMS, slug) ? [...new Set([label, GENRE_TERMS[slug][0]])] : [label];
}

export async function findGenre(slug: string) {
  const genre = GENRES.find((g) => g.slug === slug) ?? (await listGenres()).genres.find((g) => g.slug === slug);
  if (!genre) return null;
  return { ...genre, terms: GENRE_TERMS[slug] ?? [genre.label] };
}
