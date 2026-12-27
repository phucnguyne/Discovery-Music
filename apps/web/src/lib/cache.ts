import { catalogCacheDirectives, SOURCE_FETCHED_AT_HEADER, SOURCE_FRESH_UNTIL_HEADER } from '@music/config';

export function captureCatalogFreshness(headers: Headers, upstream: Headers) {
  for (const name of [SOURCE_FETCHED_AT_HEADER, SOURCE_FRESH_UNTIL_HEADER]) {
    const value = upstream.get(name);
    const previous = headers.get(name);
    if (value && Number.isFinite(Date.parse(value)) && (!previous || Date.parse(value) < Date.parse(previous))) {
      headers.set(name, value);
    }
  }
}

export function setPublicCatalogCache(
  headers: Headers,
  maxAgeSeconds: number,
  tags: string[],
  staleSeconds = Math.max(maxAgeSeconds * 4, 3600),
) {
  const sourceDeadline = headers.get(SOURCE_FRESH_UNTIL_HEADER);
  const directives = catalogCacheDirectives(maxAgeSeconds, staleSeconds, sourceDeadline ? Date.parse(sourceDeadline) : undefined);
  headers.set('Cache-Control', directives ? `public, max-age=0, ${directives}` : 'no-store');
  headers.set('Vercel-CDN-Cache-Control', directives ? `public, ${directives}` : 'no-store');
  headers.set('Vercel-Cache-Tag', tags.join(','));
}
