import { apiOrigin } from './api';

export const serverApiOrigin = process.env.INTERNAL_API_BASE_URL || apiOrigin;
