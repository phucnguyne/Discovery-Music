import { Redis } from '@upstash/redis';
import { env } from './env.js';

const url = process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN;

if (Boolean(url) !== Boolean(token)) {
  throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must both be configured');
}
if ((env.nodeEnv === 'production' || process.env.VERCEL_ENV === 'production') && !url) {
  throw new Error('Upstash Redis credentials are required for production rate limiting');
}

export const redis = url && token ? new Redis({ url, token }) : null;
export const cacheNamespace = `music:${process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development'}`;
