// apps/api/src/lib/genres.ts
import { GENRES } from '@music/types';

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

export function findGenre(slug: string) {
  const genre = GENRES.find((g) => g.slug === slug);
  if (!genre) return null;
  return { ...genre, terms: GENRE_TERMS[slug] ?? [genre.label] };
}
