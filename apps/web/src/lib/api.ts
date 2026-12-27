// apps/web/src/lib/api.ts
//
import { createMusicApiClient } from '@music/api-client';

export const apiOrigin = import.meta.env.PUBLIC_API_BASE_URL || 'http://localhost:4322';

export const api = createMusicApiClient({ baseUrl: apiOrigin, sessionBaseUrl: '/api' });
