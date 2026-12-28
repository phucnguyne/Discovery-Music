// apps/api/src/lib/cache.ts
//
import { waitUntil } from '@vercel/functions';
import { cacheNamespace, redis, snapshotRedis } from './redis.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { timeDependency } from './request-timing.js';

interface Freshness {
  sourceFetchedAt: number;
  sourceFreshUntil: number;
}

interface Entry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
  freshness?: Freshness;
}

interface CacheOptions {
  fromSource?: boolean;
  staleWhileRefreshing?: boolean;
}

const freshnessScope = new AsyncLocalStorage<{ freshness?: Freshness }>();
const store = new Map<string, Entry<unknown>>();
const pending = new Map<string, Promise<Entry<unknown>>>();
const MAX_ENTRIES = 1_000;
const STALE_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
let readsSinceCleanup = 0;

function remember<T>(key: string, entry: Entry<T>) {
  if (!store.has(key) && store.size >= MAX_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) store.delete(oldestKey);
  }
  store.set(key, entry);
}

function observeSource(freshness?: Freshness) {
  const scope = freshnessScope.getStore();
  if (!scope || !freshness) return;
  const previous = scope.freshness;
  scope.freshness = previous ? {
    sourceFetchedAt: Math.min(previous.sourceFetchedAt, freshness.sourceFetchedAt),
    sourceFreshUntil: Math.min(previous.sourceFreshUntil, freshness.sourceFreshUntil),
  } : freshness;
}

export const withCatalogFreshness = (next: () => Promise<void>) => freshnessScope.run({}, next);
export const catalogFreshness = () => freshnessScope.getStore()?.freshness;

async function refresh<T>(
  key: string, ttlMs: number, fn: () => Promise<T>, options: CacheOptions, local?: Entry<T>,
): Promise<Entry<T>> {
  // Store public catalog metadata across function instances. Keep short-lived,
  // high-cardinality search and social ranking entries in memory and the CDN.
  const shared = ttlMs >= 5 * 60 * 1000 ? (options.staleWhileRefreshing ? snapshotRedis : redis) : null;
  const sharedKey = `${cacheNamespace}:catalog:v3:${key}`;
  const entry = shared ? await timeDependency('redis', () => shared.get<Entry<T>>(sharedKey)).catch(() => null) : null;
  if (entry && entry.expiresAt > Date.now()) {
    remember(key, entry);
    return entry;
  }

  const stale = entry && (!local || entry.staleUntil > local.staleUntil) ? entry : local;
  function useStale(): Entry<T> | undefined {
    const now = Date.now();
    if (!stale || stale.staleUntil <= now) return undefined;
    remember(key, { ...stale, expiresAt: Math.min(now + RETRY_MS, stale.staleUntil) });
    return stale;
  }

  async function refreshFromSource(): Promise<Entry<T>> {
    const scope: { freshness?: Freshness } = {};
    let value: T;
    try {
      value = await freshnessScope.run(scope, fn);
    } catch (error) {
      const fallback = useStale();
      if (fallback !== undefined) return fallback;
      throw error;
    }

    const fetchedAt = Date.now();
    if (value == null) return useStale() ?? { value, expiresAt: fetchedAt, staleUntil: fetchedAt };
    const freshness = options.fromSource ? {
      sourceFetchedAt: Math.min(fetchedAt, scope.freshness?.sourceFetchedAt ?? Infinity),
      sourceFreshUntil: Math.min(fetchedAt + ttlMs, scope.freshness?.sourceFreshUntil ?? Infinity),
    } : scope.freshness;
    const expiresAt = Math.min(fetchedAt + ttlMs, freshness?.sourceFreshUntil ?? Infinity);
    const staleUntil = expiresAt + (shared ? STALE_MS : 0);
    const refreshed = { value, expiresAt, staleUntil, freshness };
    if (expiresAt > fetchedAt) {
      remember(key, refreshed);
      if (shared) {
        const write = () => shared.set(sharedKey, refreshed, { px: staleUntil - Date.now() });
        if (options.staleWhileRefreshing) waitUntil(write().catch(() => null));
        else await timeDependency('redis', write).catch(() => null);
      }
    }
    return refreshed;
  }

  // Retain the source deadline on the fallback so neither CDN can cache it as fresh.
  const fallback = options.staleWhileRefreshing ? useStale() : undefined;
  if (fallback) {
    waitUntil(refreshFromSource().catch(() => null));
    return fallback;
  }
  return refreshFromSource();
}

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>, options: CacheOptions = {}): Promise<T> {
  readsSinceCleanup += 1;
  if (readsSinceCleanup >= 64) {
    readsSinceCleanup = 0;
    const now = Date.now();
    for (const [cachedKey, entry] of store) {
      if (entry.staleUntil <= now) store.delete(cachedKey);
    }
  }

  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && hit.expiresAt > Date.now()) {
    observeSource(hit.freshness);
    return hit.value;
  }

  let request = pending.get(key) as Promise<Entry<T>> | undefined;
  if (!request) {
    request = refresh(key, ttlMs, fn, options, hit).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  const result = await request;
  observeSource(result.freshness);
  return result.value;
}

export function cachedSource<T>(key: string, ttlMs: number, fn: () => Promise<T>) {
  return cached(key, ttlMs, fn, { fromSource: true });
}

export function cachedCatalogSnapshot<T>(key: string, ttlMs: number, fn: () => Promise<T>) {
  return cached(key, ttlMs, fn, { fromSource: true, staleWhileRefreshing: true });
}
