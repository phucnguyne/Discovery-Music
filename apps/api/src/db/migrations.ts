import { fileURLToPath } from 'node:url';
import { env } from '../lib/env.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

export async function applyMigrations() {
  const { db } = await import('./client.js');

  if (env.databaseUrl) {
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder });
  } else {
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder });
  }

  console.log('@music/api: migrations applied');
}
