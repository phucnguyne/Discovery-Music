// @ts-check
import { defineConfig } from 'astro/config';

import react from '@astrojs/react';
import node from '@astrojs/node';
import vercel from '@astrojs/vercel';

// https://astro.build/config
export default defineConfig({
  output: 'server',
  integrations: [react()],
  adapter: process.env.ASTRO_DEPLOY_TARGET === 'node' ? node({ mode: 'standalone' }) : vercel(),
});
