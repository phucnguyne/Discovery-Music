export function setPublicCatalogCache(
  headers: Headers,
  maxAgeSeconds: number,
  tags: string[],
) {
  const staleSeconds = Math.max(maxAgeSeconds * 4, 3600);
  headers.set(
    'Cache-Control',
    `public, max-age=0, s-maxage=${maxAgeSeconds}, stale-while-revalidate=${staleSeconds}`,
  );
  headers.set(
    'Vercel-CDN-Cache-Control',
    `public, s-maxage=${maxAgeSeconds}, stale-while-revalidate=${staleSeconds}`,
  );
  headers.set('Vercel-Cache-Tag', tags.join(','));
}
