import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';

config();

const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
const nodeEnv = process.env.NODE_ENV ?? 'development';
const jwtSecret = process.env.JWT_SECRET || (nodeEnv === 'development' ? randomBytes(32).toString('hex') : undefined);

if (process.env.VERCEL_ENV === 'production' && !databaseUrl) {
  throw new Error('DATABASE_URL is required on Vercel production');
}

if (!jwtSecret) {
  throw new Error('JWT_SECRET is required');
}

export const env = {
  databaseUrl,
  jwtSecret,
  nodeEnv,
  apiPort: Number(process.env.PORT ?? process.env.API_PORT ?? 4322),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:4321',
} as const;
