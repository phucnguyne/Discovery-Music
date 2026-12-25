import { APPLE_MUSIC_STOREFRONTS } from '@music/types';

export function readStorefront(value: string | null) {
  const country = value?.toLowerCase();
  return country && APPLE_MUSIC_STOREFRONTS.includes(country) ? country : undefined;
}

export function withStorefront(href: string, country?: string) {
  if (!country) return href;
  const separator = href.includes('?') ? '&' : '?';
  return `${href}${separator}country=${encodeURIComponent(country)}`;
}
