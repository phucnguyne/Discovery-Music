import { isIP } from 'node:net';
import type { Context } from 'hono';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

interface Bucket {
  count: number;
  windowStart: number;
  windowMs: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20_000;
let callsSinceCleanup = 0;
const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

if (Boolean(redisUrl) !== Boolean(redisToken)) {
  throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must both be configured');
}
if (process.env.NODE_ENV === 'production' && !redisUrl) {
  throw new Error('Upstash Redis credentials are required for production rate limiting');
}

const redis = redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;
const distributedLimiters = new Map<string, Ratelimit>();

/** The ingress proxy must append the connecting address to X-Forwarded-For.
 * Use the last valid address, not the first (which a caller can often spoof). */
export function clientIp(c: Context): string {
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
        prefix: `music:${process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development'}:ratelimit`,
      });
      distributedLimiters.set(configKey, limiter);
    }
    const result = await limiter.limit(key);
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
