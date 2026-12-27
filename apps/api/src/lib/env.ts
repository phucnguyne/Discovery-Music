import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';

config({ override: true });

const databaseUrl = process.env.DATABASE_URL;
const nodeEnv = process.env.NODE_ENV ?? 'development';
const jwtSecret = process.env.JWT_SECRET || (nodeEnv === 'development' ? randomBytes(32).toString('hex') : undefined);

if (!jwtSecret) {
  throw new Error('JWT_SECRET is required in apps/api/.env');
}

export const env = {
  databaseUrl,
  jwtSecret,
  nodeEnv,
  apiPort: Number(process.env.PORT ?? process.env.API_PORT ?? 4322),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:4321',
} as const;
