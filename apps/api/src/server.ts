import { serve } from '@hono/node-server';
import { API_PORT } from '@music/config';
import app from './index.js';

process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('@music/api: unhandled rejection', reason);
});
process.on('uncaughtException', (err) => {
  // eslint-disable-next-line no-console
  console.error('@music/api: uncaught exception', err);
});

serve({ fetch: app.fetch, port: API_PORT, hostname: '0.0.0.0' }, (info) => {
  // eslint-disable-next-line no-console
  console.log(`@music/api listening on http://0.0.0.0:${info.port}`);
});
