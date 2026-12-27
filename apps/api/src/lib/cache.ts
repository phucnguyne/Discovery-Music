// apps/api/src/lib/cache.ts
//
import { cacheNamespace, redis } from './redis.js';
import { timeDependency } from './request-timing.js';

interface Entry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
}

const store = new Map<string, Entry<unknown>>();
const pending = new Map<string, Promise<unknown>>();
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

async function refresh<T>(key: string, ttlMs: number, fn: () => Promise<T>, local?: Entry<T>): Promise<T> {
  // Store public catalog metadata across function instances. Keep short-lived,
  // high-cardinality search and social ranking entries in memory and the CDN.
  const shared = ttlMs >= 5 * 60 * 1000 ? redis : null;
  const sharedKey = `${cacheNamespace}:catalog:v2:${key}`;
  const entry = shared ? await timeDependency('redis', () => shared.get<Entry<T>>(sharedKey)).catch(() => null) : null;
  if (entry && entry.expiresAt > Date.now()) {
    remember(key, entry);
    return entry.value;
  }

  const stale = entry ?? local;
  function useStale(): T | undefined {
    const now = Date.now();
    if (!stale || stale.staleUntil <= now) return undefined;
    remember(key, { ...stale, expiresAt: Math.min(now + RETRY_MS, stale.staleUntil) });
    return stale.value;
  }

  let value: T;
  try {
    value = await fn();
  } catch (error) {
    const fallback = useStale();
    if (fallback !== undefined) return fallback;
    throw error;
  }

  if (value == null) return useStale() ?? value;
  const expiresAt = Date.now() + ttlMs;
  const staleUntil = expiresAt + (shared ? STALE_MS : 0);
  const refreshed = { value, expiresAt, staleUntil };
  remember(key, refreshed);
  if (shared) {
    await timeDependency('redis', () => shared.set(sharedKey, refreshed, { px: ttlMs + STALE_MS })).catch(() => null);
  }
  return value;
}

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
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
    return hit.value;
  }
  const inFlight = pending.get(key) as Promise<T> | undefined;
  if (inFlight) return inFlight;

  const request = refresh(key, ttlMs, fn, hit).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
