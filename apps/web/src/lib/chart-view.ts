import { APPLE_MUSIC_STOREFRONTS, MUSIC_CHART_KINDS, MUSIC_CHART_LIMIT, MUSIC_CHART_PAGE_SIZE, type MusicChartKind } from '@music/types';
import { readStorefront } from './storefront';

export type ChartView = MusicChartKind | 'favorites';

const names = new Intl.DisplayNames('en', { type: 'region' });
export const chartStorefronts = APPLE_MUSIC_STOREFRONTS
  .map((country) => ({ country, label: names.of(country.toUpperCase()) ?? country.toUpperCase() }))
  .sort((a, b) => a.label.localeCompare(b.label, 'en'));

export function chartViewFromParams(params: URLSearchParams) {
  const view = params.get('view');
  const kind: ChartView = view === 'favorites' ? view : MUSIC_CHART_KINDS.find((item) => item === view) ?? 'songs';
  const country = readStorefront(params.get('country')) ?? 'us';
  const offset = Number(params.get('offset') ?? '0');
  const validOffset = Number.isInteger(offset) && offset >= 0 &&
    offset < MUSIC_CHART_LIMIT && offset % MUSIC_CHART_PAGE_SIZE === 0;
  return { kind, country, offset: kind !== 'favorites' && validOffset ? offset : 0 };
}

export function chartHref(kind: ChartView, country: string, offset = 0) {
  const params = new URLSearchParams();
  if (kind !== 'songs') params.set('view', kind);
  if (country !== 'us') params.set('country', country);
  if (offset > 0) params.set('offset', String(offset));
  return params.size ? `/charts?${params}` : '/charts';
}
