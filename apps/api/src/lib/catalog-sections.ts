import { waitUntil } from '@vercel/functions';

const SSR_CATALOG_BUDGET_MS = 2_100;

// The web SSR request has a three-second deadline, including the rate limit
// check and network hops. Continue warming the cache if only one section is ready.
export async function settleCatalogSections<A, B>(main: Promise<A>, related: Promise<B>, startedAt: number) {
  let primary: A | undefined;
  let secondary: B | undefined;
  const pending = Promise.all([
    main.then((value) => { primary = value; }, () => {}),
    related.then((value) => { secondary = value; }, () => {}),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const remaining = Math.max(0, SSR_CATALOG_BUDGET_MS - (performance.now() - startedAt));
    const deadline = new Promise<false>((resolve) => { timer = setTimeout(resolve, remaining, false); });
    const completed = await Promise.race([pending.then(() => true), deadline]);
    if (!completed) waitUntil(pending);
    return { primary, secondary };
  } finally {
    clearTimeout(timer);
  }
}
