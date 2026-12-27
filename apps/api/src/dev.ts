import { applyMigrations } from './db/migrations.js';
import { env } from './lib/env.js';

// An external PostgreSQL database has its own migration lifecycle.
if (!env.databaseUrl) await applyMigrations();

await import('./server.js');
