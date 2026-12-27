// apps/api/src/db/migrate.ts
//
// `pnpm db:migrate` — applies everything in apps/api/drizzle/ (generated
// by `pnpm db:generate`) to whichever database client.ts currently points
// at. Safe to run repeatedly; Drizzle tracks what's already applied.
import { applyMigrations } from './migrations.js';

applyMigrations().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('@music/api: migration failed', err);
  process.exit(1);
});
