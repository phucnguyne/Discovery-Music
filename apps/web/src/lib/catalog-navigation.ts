const localOrigin = 'https://discovery.invalid';
const destinations: Record<string, string> = {
  '/': 'home',
  '/search': 'search',
  '/charts': 'charts',
  '/genre': 'genres',
  '/profile': 'profile',
  '/favorites': 'favorites',
  '/recently-played': 'recently played',
  '/most-played': 'most played',
  '/following': 'following',
  '/playlists': 'playlists',
};
const detailLabels: Record<string, string> = {
  artist: 'artist',
  album: 'album',
  track: 'song',
  radio: 'song radio',
  genre: 'genre',
};
const returnParameters = ['q', 'country', 'view', 'offset', 'sort'] as const;

export function isCatalogId(value: string | null | undefined): value is string {
  return Boolean(value && /^[1-9]\d{0,19}$/.test(value));
}

function localUrl(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.length > 2048) return null;
  try {
    const url = new URL(path, localOrigin);
    return url.origin === localOrigin ? url : null;
  } catch {
    return null;
  }
}

function returnDestination(path: string, parentDepth = 2): { href: string; label: string } | null {
  const url = localUrl(path);
  if (!url) return null;
  let pathname = url.pathname.replace(/\/$/, '') || '/';
  if (pathname === '/home/catalog') return { href: '/', label: 'home' };
  if (pathname === '/charts/entries') pathname = '/charts';
  const [, resource, id] = pathname.split('/');
  const detail = pathname.split('/').length === 3 && Object.hasOwn(detailLabels, resource) &&
    (resource === 'genre' ? /^[a-z0-9%-]+$/i.test(id) : isCatalogId(id));
  const label = destinations[pathname] ?? (detail ? detailLabels[resource] : undefined);
  if (!label) return null;

  const params = new URLSearchParams();
  for (const name of returnParameters) {
    const value = url.searchParams.get(name);
    if (value && value.length <= (name === 'q' ? 200 : 20)) params.set(name, value);
  }
  if (parentDepth > 0) {
    const parent = returnDestination(url.searchParams.get('back') ?? '', parentDepth - 1);
    if (parent && parent.href.split('?')[0] !== pathname) params.set('back', parent.href);
  }
  return { href: params.size ? `${pathname}?${params}` : pathname, label };
}

export function withCatalogReturn(href: string, source: URL | string): string {
  const target = localUrl(href);
  if (!target) return href;
  const from = returnDestination(typeof source === 'string' ? source : source.pathname + source.search);
  if (!from || from.href.split('?')[0] === target.pathname || target.searchParams.has('back')) return href;
  target.searchParams.set('back', from.href);
  return target.pathname + target.search + target.hash;
}

export function catalogReturn(url: URL, fallback = '/') {
  const currentPath = url.pathname.replace(/\/$/, '') || '/';
  const explicit = returnDestination(url.searchParams.get('back') ?? '');
  if (explicit && explicit.href.split('?')[0] !== currentPath) return explicit;
  const search = url.searchParams.get('q')?.trim();
  if (url.searchParams.get('from') === 'search' && search && search.length <= 200) {
    return { href: '/search?' + new URLSearchParams({ q: search }), label: 'search' };
  }
  return returnDestination(fallback) ?? { href: '/', label: 'home' };
}
