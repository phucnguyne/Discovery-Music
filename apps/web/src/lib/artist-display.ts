import { isCatalogId } from './catalog-navigation';
import { withStorefront } from './storefront';

export interface DisplayArtist {
  name: string;
  href: string;
}

export function artistHref(name: string, id?: string, country?: string): string {
  const query = name.trim();
  if (query.toLowerCase() === 'various artists') return '/search?' + new URLSearchParams({ q: query });
  return withStorefront(isCatalogId(id) ? `/artist/${encodeURIComponent(id)}`
    : query ? `/artist/resolve?name=${encodeURIComponent(query)}` : '/search', country);
}

export function getDisplayArtists(artistName: string, artistId?: string, country?: string): DisplayArtist[] {
  const names = artistName
    .split(/\s*(?:,|&| and )\s*/i)
    .map((name) => name.trim())
    .filter(Boolean);

  return names.map((name, index) => ({
    name,
    href: artistHref(name, index === 0 ? artistId : undefined, country),
  }));
}
