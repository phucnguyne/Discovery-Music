import { AsyncLocalStorage } from 'node:async_hooks';
import { createMiddleware } from 'hono/factory';

type Dependency = 'redis' | 'postgres' | 'apple';
const requestTimings = new AsyncLocalStorage<Map<Dependency, number>>();

export const timeCatalogRequest = createMiddleware(async (c, next) => {
  const start = performance.now();
  const timings = new Map<Dependency, number>();
  await requestTimings.run(timings, next);
  const total = performance.now() - start;
  const entries = [...timings].map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`);
  c.header('Server-Timing', [`api-process;dur=${total.toFixed(1)}`, ...entries].join(', '), { append: true });
});

export async function timeDependency<T>(name: Dependency, operation: () => PromiseLike<T>): Promise<T> {
  const timings = requestTimings.getStore();
  if (!timings) return operation();
  const start = performance.now();
  try {
    return await operation();
  } finally {
    timings.set(name, (timings.get(name) ?? 0) + performance.now() - start);
  }
}
