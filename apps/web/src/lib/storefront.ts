import { APPLE_MUSIC_STOREFRONTS } from '@music/types';

export function readStorefront(value: string | null) {
  const country = value?.toLowerCase();
  return country && APPLE_MUSIC_STOREFRONTS.includes(country) ? country : undefined;
}

export function withStorefront(href: string, country?: string) {
  if (!country) return href;
  const hash = href.indexOf('#');
  const path = hash === -1 ? href : href.slice(0, hash);
  const fragment = hash === -1 ? '' : href.slice(hash);
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}country=${encodeURIComponent(country)}${fragment}`;
}
