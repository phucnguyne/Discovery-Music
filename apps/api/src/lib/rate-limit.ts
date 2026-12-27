import { isIP } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { Ratelimit } from '@upstash/ratelimit';
import { cacheNamespace, redis } from './redis.js';
import { timeDependency } from './request-timing.js';

interface Bucket {
  count: number;
  windowStart: number;
  windowMs: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20_000;
let callsSinceCleanup = 0;
const distributedLimiters = new Map<string, Ratelimit>();

/** The ingress proxy must append the connecting address to X-Forwarded-For.
 * Use the last valid address, not the first (which a caller can often spoof). */
export function clientIp(c: Context): string {
  const proxySecret = process.env.API_PROXY_SECRET;
  const proxyIp = c.req.header('x-discovery-client-ip');
  const suppliedSecret = c.req.header('x-discovery-proxy-secret');
  if (proxySecret && proxyIp && suppliedSecret && isIP(proxyIp)) {
    const expected = Buffer.from(proxySecret);
    const supplied = Buffer.from(suppliedSecret);
    if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) return proxyIp;
  }

  const forwarded = c.req.header('x-forwarded-for');
  if (!forwarded) return 'unknown';

  const addresses = forwarded.split(',').map((address) => address.trim());
  for (let i = addresses.length - 1; i >= 0; i -= 1) {
    const address = addresses[i];
    if (address && isIP(address) !== 0) return address;
  }
  return 'unknown';
}

/** Uses shared Redis limits when configured; local development and tests use
 * bounded in-memory buckets so they need no external service. */
export async function withinRateLimit(key: string, max: number, windowMs: number): Promise<boolean> {
  if (redis) {
    const configKey = `${max}:${windowMs}`;
    let limiter = distributedLimiters.get(configKey);
    if (!limiter) {
      limiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(max, `${windowMs / 1000} s`),
        prefix: `${cacheNamespace}:ratelimit`,
      });
      distributedLimiters.set(configKey, limiter);
    }
    const activeLimiter = limiter;
    const result = await timeDependency('redis', () => activeLimiter.limit(key));
    return result.success;
  }

  const now = Date.now();
  callsSinceCleanup += 1;
  if (callsSinceCleanup >= 256) {
    callsSinceCleanup = 0;
    for (const [bucketKey, bucket] of buckets) {
      if (now - bucket.windowStart >= bucket.windowMs) buckets.delete(bucketKey);
    }
  }

  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart >= bucket.windowMs) {
    if (buckets.size >= MAX_BUCKETS) return false;
    buckets.set(key, { count: 1, windowStart: now, windowMs });
    return true;
  }

  bucket.count += 1;
  return bucket.count <= max;
}
