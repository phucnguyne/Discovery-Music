import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const cwd = process.cwd();
let directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'music-cache-test-'));
  process.chdir(directory);
  Object.assign(process.env, {
    DATABASE_URL: '',
    JWT_SECRET: 'fixture-only',
    NODE_ENV: 'test',
    VERCEL_ENV: '',
    UPSTASH_REDIS_REST_URL: 'http://redis-fixture.test',
    UPSTASH_REDIS_REST_TOKEN: 'fixture-only',
  });
});
after(async () => {
  process.chdir(cwd);
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('returns an expired snapshot with its original deadline while doing one refresh', { timeout: 8_000 }, async (t) => {
  const expiresAt = Date.now() - 1_000;
  const stale = {
    value: ['cached album'], expiresAt, staleUntil: expiresAt + 60_000,
    freshness: { sourceFetchedAt: expiresAt - 900_000, sourceFreshUntil: expiresAt },
  };
  const wrote = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const commands = JSON.parse(init.body);
    const replies = commands.map(([command, _key, value]) => {
      if (command.toLowerCase() === 'get') return { result: JSON.stringify(stale) };
      wrote.resolve(JSON.parse(value));
      return { result: 'OK' };
    });
    return Response.json(replies);
  });
  const { cachedCatalogSnapshot, catalogFreshness, withCatalogFreshness } = await import('../src/lib/cache.ts');
  const refresh = Promise.withResolvers();
  const fetchSource = t.mock.fn(() => refresh.promise);
  try {
    const read = () => cachedCatalogSnapshot('fixture:catalog', 900_000, fetchSource);
    await withCatalogFreshness(async () => {
      assert.deepEqual(await read(), stale.value);
      assert.deepEqual(catalogFreshness(), stale.freshness);
    });
    assert.deepEqual(await read(), stale.value);
    assert.equal(fetchSource.mock.callCount(), 1);
    refresh.resolve(['new album']);
    const saved = await wrote.promise;
    assert.deepEqual(saved.value, ['new album']);
    assert.ok(saved.freshness.sourceFetchedAt > expiresAt);
    assert.deepEqual(await read(), ['new album']);
  } finally {
    refresh.resolve(null);
  }
});

test('stops a stalled Redis read and returns the source value before the shared write finishes', { timeout: 5_000 }, async (t) => {
  const writeStarted = Promise.withResolvers();
  const finishWrite = Promise.withResolvers();
  let readAborted = false;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const [[command]] = JSON.parse(init.body);
    if (command.toLowerCase() === 'get') {
      try {
        await delay(3_000, undefined, { signal: init.signal });
      } catch (error) {
        readAborted = init.signal.aborted;
        throw error;
      }
      return Response.json([{ result: null }]);
    }
    writeStarted.resolve();
    await finishWrite.promise;
    return Response.json([{ result: 'OK' }]);
  });

  const { cachedCatalogSnapshot } = await import('../src/lib/cache.ts');
  try {
    const value = await cachedCatalogSnapshot('fixture:stalled', 900_000, async () => ['source album']);
    await writeStarted.promise;
    assert.deepEqual(value, ['source album']);
    assert.equal(readAborted, true);
  } finally {
    finishWrite.resolve();
  }
});
