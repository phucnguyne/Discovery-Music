// apps/api/src/index.ts
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { compress } from 'hono/compress';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { env } from './lib/env.js';
import { checkReadiness } from './lib/readiness.js';
import { catalog } from './routes/catalog.js';
import { auth } from './routes/auth.js';
import { me } from './routes/me.js';
import { timeCatalogRequest } from './lib/request-timing.js';

const app = new Hono();
const allowedOrigin = new URL(env.webOrigin).origin;

app.use(
  '*',
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    referrerPolicy: 'strict-origin-when-cross-origin',
    xFrameOptions: 'DENY',
    xContentTypeOptions: 'nosniff',
    strictTransportSecurity:
      process.env.NODE_ENV === 'production' ? 'max-age=31536000' : false,
  }),
);

app.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const origin = c.req.header('Origin');
    if (origin) {
      let requestOrigin: string;
      try {
        requestOrigin = new URL(origin).origin;
      } catch {
        return c.json({ ok: false, error: 'invalid origin' }, 403);
      }
      if (requestOrigin !== allowedOrigin) {
        return c.json({ ok: false, error: 'origin not allowed' }, 403);
      }
    } else if (c.req.header('Sec-Fetch-Site') === 'cross-site') {
      return c.json({ ok: false, error: 'cross-site request not allowed' }, 403);
    }
  }
  await next();
});

app.use(
  '*',
  cors({
    origin: allowedOrigin,
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    credentials: true,
  }),
);

app.use(
  '*',
  bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ ok: false, error: 'request body too large' }, 413),
  }),
);

// gzip/deflate every response above hono's default size threshold — the
// catalog JSON responses (search results, artist profiles) are the ones
// that actually benefit; tiny responses (auth, /health) pass through
// basically free.
app.use('*', compress());

// One structured line per request: method, path, and how long it
// took. This is the "monitoring" a small single-instance API actually
// needs day to day — enough to grep for slow endpoints or a spike in 5xx
// from whatever's collecting this process's stdout, without wiring up a
// separate APM service for a project this size.
app.use('*', async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  // eslint-disable-next-line no-console
  console.log(`${c.req.method} ${c.req.path} ${ms}ms`);
});

app.get('/health', (c) => c.json({ ok: true, service: '@music/api' }, 200, { 'Cache-Control': 'no-store' }));

app.get('/ready', async (c) => {
  const dependencies = await checkReadiness();
  const ok = Object.values(dependencies).every((status) => status !== 'unavailable');
  return c.json({ ok, dependencies }, ok ? 200 : 503, { 'Cache-Control': 'no-store' });
});

app.use('/catalog/*', timeCatalogRequest);
app.route('/catalog', catalog);
app.route('/auth', auth);
app.route('/me', me);

app.notFound((c) => c.json({ ok: false, error: 'not found' }, 404));

app.onError((err, c) => {
  // eslint-disable-next-line no-console
  console.error('@music/api: unhandled error', err);
  return c.json({ ok: false, error: 'internal server error' }, 500);
});

export default app;
