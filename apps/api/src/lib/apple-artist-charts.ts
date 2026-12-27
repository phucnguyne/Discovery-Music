import type { Artist, Track } from '@music/types';
import { timeDependency } from './request-timing.js';

interface SongLockup {
  title: string;
  duration?: number;
  contentDescriptor?: { kind: string; identifiers?: { storeAdamID?: string }; url?: string };
  artwork?: { dictionary?: { url?: string } };
  subtitleLinks?: { title?: string }[];
  tertiaryLinks?: { title?: string }[];
}

interface ArtistPageData {
  data?: { data?: { sections?: { id: string; items?: SongLockup[] }[] } }[];
}

function topSongsUrl(artist: Artist, country: string) {
  if (!artist.profileUrl) return null;
  const url = URL.parse(artist.profileUrl);
  if (!url || !['https://music.apple.com', 'https://itunes.apple.com'].includes(url.origin)) return null;
  const [, , kind, slug, id] = url.pathname.split('/');
  if (kind !== 'artist' || !slug || id !== artist.id) return null;
  return `https://music.apple.com/${country}/artist/${slug}/${id}/top-songs`;
}

export async function fetchAppleArtistTopSongs(artist: Artist, country: string): Promise<Track[] | null> {
  const url = topSongsUrl(artist, country);
  let outcome = 'missing_profile_url';
  let received = 0;
  let usable = 0;
  try {
    if (!url) return null;
    outcome = 'request_failed';
    // Read the public Top Songs page's song metadata in Apple's order.
    const html = await timeDependency('apple', async (): Promise<string | null> => {
      const response = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { Accept: 'text/html' } });
      if (!response.ok) {
        outcome = response.status === 404 ? 'not_found' : 'http_error';
        return null;
      }
      return response.text();
    });
    if (html === null) return null;
    outcome = 'missing_section';
    const payload = html.match(/<script\b[^>]*\bid=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!payload) return null;
    outcome = 'invalid_payload';
    const data = JSON.parse(payload) as ArtistPageData;
    outcome = 'missing_section';
    const section = data.data?.[0]?.data?.sections?.find(({ id }) => id === `${artist.id} - top-songs`);
    if (!Array.isArray(section?.items)) return null;

    const tracks = new Map<string, Track>();
    for (const item of section.items) {
      const descriptor = item.contentDescriptor;
      if (descriptor?.kind !== 'song') continue;
      received++;
      const id = descriptor?.identifiers?.storeAdamID;
      if (!id || !/^\d{1,20}$/.test(id) || !item.title || tracks.has(id)) continue;

      const cover = item.artwork?.dictionary?.url;
      tracks.set(id, {
        id,
        title: item.title,
        artistId: artist.id,
        artistName: item.subtitleLinks?.flatMap(({ title }) => title ? [title] : []).join(', ') || artist.name,
        albumTitle: item.tertiaryLinks?.[0]?.title,
        coverUrl: cover?.replace('{w}', '600').replace('{h}', '600').replace('{f}', 'jpg') ?? '',
        durationMs: item.duration,
        viewUrl: descriptor.url?.startsWith('https://music.apple.com/') ? descriptor.url : undefined,
      });
    }
    usable = tracks.size;
    outcome = usable === 0 ? 'empty' : usable < received ? 'partial' : 'available';
    return usable ? [...tracks.values()] : null;
  } catch {
    return null;
  } finally {
    console.info(JSON.stringify({ event: 'apple_top_songs', artistId: artist.id, storefront: country, outcome, received, usable }));
  }
}
