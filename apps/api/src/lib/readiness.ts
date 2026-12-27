import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { env } from './env.js';
import { redis } from './redis.js';

const PROBE_TIMEOUT_MS = 1_500;
type Status = 'ready' | 'unavailable' | 'disabled';

function probe(check: () => PromiseLike<boolean>) {
  let pending: Promise<boolean> | undefined;
  return async (): Promise<Status> => {
    pending ??= Promise.resolve().then(check).catch(() => false).finally(() => { pending = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(resolve, PROBE_TIMEOUT_MS, false); });
      return await Promise.race([pending, timeout]) ? 'ready' : 'unavailable';
    } finally {
      clearTimeout(timer);
    }
  };
}

const databaseReady = probe(async () => {
  await db.execute(sql`select 1`);
  return true;
});
const redisReady = redis ? probe(async () => await redis?.ping() === 'PONG') : null;

export async function checkReadiness() {
  const [database, cache] = await Promise.all([databaseReady(), redisReady?.() ?? 'disabled']);
  return { [env.databaseUrl ? 'postgres' : 'pglite']: database, redis: cache };
}
