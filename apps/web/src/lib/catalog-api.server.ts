import { createMusicApiClient } from '@music/api-client';
import { serverApiOrigin } from './api-origin.server';
import { captureCatalogFreshness } from './cache';

const CATALOG_TIMEOUT_MS = 3_000;

export function catalogApi(headers: Headers, timeoutMs = CATALOG_TIMEOUT_MS) {
  return createMusicApiClient({
    baseUrl: serverApiOrigin,
    timeoutMs,
    fetchImpl: async (request, init) => {
      const start = performance.now();
      try {
        const response = await fetch(request, init);
        captureCatalogFreshness(headers, response.headers);
        const cache = response.headers.get('x-vercel-cache');
        if (cache) headers.append('Server-Timing', `api-cdn;desc="${cache}"`);
        const upstream = response.headers.get('Server-Timing');
        if (upstream && cache !== 'HIT' && cache !== 'STALE') headers.append('Server-Timing', upstream);
        return response;
      } finally {
        headers.append('Server-Timing', `web-api;dur=${(performance.now() - start).toFixed(1)}`);
      }
    },
  });
}
