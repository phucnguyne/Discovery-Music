// apps/api/src/lib/itunes-provider.ts
//
// This is now the single integration point with iTunes. Neither apps/web
// nor a future apps/mobile talk to itunes.apple.com directly anymore —
// they only see @music/types shapes coming back from apps/api. Swapping
// or adding a provider (Spotify, etc.) means editing this file, not every
// app that consumes music data.
import { MUSIC_CHART_LIMIT, type Album, type Artist, type Track } from '@music/types';
import { timeDependency } from './request-timing.js';

const GENRES_URL = 'https://itunes.apple.com/WebObjects/MZStoreServices.woa/ws/genres?id=34';
const SEARCH_URL = 'https://itunes.apple.com/search';
const LOOKUP_URL = 'https://itunes.apple.com/lookup';
// This chart feed supplies rank, credited artist, and artwork. Track lookup adds artist IDs and preview metadata.
const CHARTS_BASE_URL = 'https://rss.marketingtools.apple.com/api/v2';

interface RawTrack {
  wrapperType: 'track';
  kind?: string;
  trackId: number;
  trackName: string;
  artistId: number;
  artistName: string;
  collectionId?: number;
  collectionName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
  trackViewUrl?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  releaseDate?: string;
}

interface RawAlbum {
  wrapperType: 'collection';
  collectionId: number;
  collectionName: string;
  artistId: number;
  artistName: string;
  artworkUrl100?: string;
  trackCount?: number;
  primaryGenreName?: string;
  releaseDate?: string;
  collectionViewUrl?: string;
}

interface RawArtist {
  wrapperType: 'artist';
  artistId: number;
  artistName: string;
  primaryGenreName?: string;
  artistViewUrl?: string;
  artistLinkUrl?: string;
}

// Shape of items inside rss.marketingtools.apple.com's `feed.results[]`.
// Deliberately separate from RawTrack/RawAlbum above — this is a different
// upstream with a different (smaller) set of fields, no wrapperType tag,
// and no artistId.
interface RawChartSong {
  id: string;
  name: string;
  artistName: string;
  releaseDate?: string;
  artworkUrl100?: string;
  url?: string;
  genres?: { genreId: string; name: string; url: string }[];
}

interface RawChartAlbum {
  id: string;
  name: string;
  artistName: string;
  releaseDate?: string;
  artworkUrl100?: string;
  url?: string;
  genres?: { genreId: string; name: string; url: string }[];
}

interface ChartFeedResponse<T> {
  feed: { title: string; results: T[] };
}

async function safeFetchJSON<T>(url: string, timeoutMs = 6000): Promise<T | null> {
  return timeDependency('apple', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  });
}
export async function fetchMusicGenreNames(): Promise<string[] | null> {
  const data = await safeFetchJSON<{ '34'?: { subgenres?: Record<string, { name?: string }> } }>(GENRES_URL);
  const subgenres = data?.['34']?.subgenres;
  if (!subgenres) return null;
  const names = Object.values(subgenres).flatMap(({ name }) => typeof name === 'string' && name ? [name] : []);
  return names.length > 0 ? names : null;
}

function artworkSrc(url: string | undefined, size = 600): string {
  if (!url) return '';
  return url.replace(/\/\d+x\d+bb\.(jpg|png)/, `/${size}x${size}bb.$1`);
}

function toTrack(t: RawTrack): Track {
  return {
    id: String(t.trackId),
    title: t.trackName,
    artistId: t.artistId ? String(t.artistId) : '',
    artistName: t.artistName,
    albumId: t.collectionId ? String(t.collectionId) : undefined,
    albumTitle: t.collectionName,
    coverUrl: artworkSrc(t.artworkUrl100, 600),
    durationMs: t.trackTimeMillis,
    genre: t.primaryGenreName,
    releaseDate: t.releaseDate,
    previewUrl: t.previewUrl,
    viewUrl: t.trackViewUrl,
  };
}

function toAlbum(a: RawAlbum): Album {
  return {
    id: String(a.collectionId),
    title: a.collectionName,
    artistId: a.artistId ? String(a.artistId) : '',
    artistName: a.artistName,
    coverUrl: artworkSrc(a.artworkUrl100, 600),
    releaseDate: a.releaseDate,
    trackCount: a.trackCount,
    genre: a.primaryGenreName,
    viewUrl: a.collectionViewUrl,
  };
}

function toArtist(a: RawArtist): Artist {
  return {
    id: String(a.artistId),
    name: a.artistName,
    genre: a.primaryGenreName,
    profileUrl: a.artistLinkUrl ?? a.artistViewUrl,
  };
}

// artistId is unavailable from this feed. Using '' (not a fake numeric id)
// so downstream code can check `track.artistId === ''` to hide/disable
// "go to artist" links instead of navigating to a wrong or invented artist.
function chartSongToTrack(s: RawChartSong): Track {
  return {
    id: s.id,
    title: s.name,
    artistId: '',
    artistName: s.artistName,
    coverUrl: artworkSrc(s.artworkUrl100, 600),
    genre: s.genres?.[0]?.name,
    releaseDate: s.releaseDate,
    viewUrl: s.url,
  };
}

function chartAlbumToAlbum(a: RawChartAlbum): Album {
  return {
    id: a.id,
    title: a.name,
    artistId: '',
    artistName: a.artistName,
    coverUrl: artworkSrc(a.artworkUrl100, 600),
    releaseDate: a.releaseDate,
    genre: a.genres?.[0]?.name,
    viewUrl: a.url,
  };
}

async function searchMusic<T>(term: string, entity: 'song' | 'album' | 'musicArtist', limit: number, country?: string, timeoutMs?: number): Promise<T[] | null> {
  const url = `${SEARCH_URL}?term=${encodeURIComponent(term)}&media=music&entity=${entity}&limit=${limit}${country ? `&country=${country}` : ''}`;
  const data = await safeFetchJSON<{ results: T[] }>(url, timeoutMs);
  return Array.isArray(data?.results) ? data.results : null;
}

export async function searchTracks(term: string, limit = 12, country?: string, timeoutMs?: number): Promise<Track[] | null> {
  const results = await searchMusic<RawTrack>(term, 'song', limit, country, timeoutMs);
  return results?.filter((r) => r.wrapperType === 'track').map(toTrack) ?? null;
}

const MAX_SEARCH_TRACKS = 200;

function interleaveTrackResults(results: Track[][], limit: number): Track[] {
  const uniqueTracks = new Map<string, Track>();
  const maxRank = Math.max(...results.map((tracks) => tracks.length));

  // Keep the order within each keyword's results and take the first occurrence of each track.
  for (let rank = 0; rank < maxRank; rank += 1) {
    for (const tracks of results) {
      const track = tracks[rank];
      if (!track || uniqueTracks.has(track.id)) continue;
      uniqueTracks.set(track.id, track);
      if (uniqueTracks.size === limit) return [...uniqueTracks.values()];
    }
  }

  return [...uniqueTracks.values()];
}

export async function searchTracksPage(
  term: string,
  offset: number,
  pageSize = 10,
): Promise<{ tracks: Track[]; hasMore: boolean } | null> {
  const end = offset + pageSize;
  const limit = Math.min(end + 1, MAX_SEARCH_TRACKS);
  const results = await searchTracks(term, limit);
  if (results === null) return null;

  const tracks = interleaveTrackResults([results], limit);
  return {
    tracks: tracks.slice(offset, end),
    hasMore: tracks.length > end,
  };
}

export async function searchTracksByTerms(terms: string[]): Promise<Track[] | null> {
  // Use a fixed upstream limit so changing pages never changes the mix of ranked results.
  const results = await Promise.all(terms.map((term) => searchTracks(term, MAX_SEARCH_TRACKS)));
  const available = results.filter((tracks) => tracks !== null);
  const total = available.reduce((count, tracks) => count + tracks.length, 0);
  return available.length > 0 ? interleaveTrackResults(available, total) : null;
}

export async function searchAlbums(term: string, limit = 12): Promise<Album[] | null> {
  const results = await searchMusic<RawAlbum>(term, 'album', limit);
  return results?.filter((r) => r.wrapperType === 'collection').map(toAlbum) ?? null;
}

export async function searchArtists(term: string, limit = 8, country?: string): Promise<Artist[] | null> {
  const results = await searchMusic<RawArtist>(term, 'musicArtist', limit, country);
  return results?.filter((r) => r.wrapperType === 'artist').map(toArtist) ?? null;
}

export async function lookupArtist(artistId: string, country = 'us'): Promise<Artist | null | undefined> {
  const url = `${LOOKUP_URL}?id=${artistId}&entity=musicArtist&country=${country}`;
  const data = await safeFetchJSON<{ results: RawArtist[] }>(url);
  if (!Array.isArray(data?.results)) return null;
  const found = data.results.find((r) => r.wrapperType === 'artist');
  return found ? toArtist(found) : undefined;
}

export async function lookupArtistAlbums(artistId: string, limit = 200, country = 'us'): Promise<Album[] | null> {
  const url = `${LOOKUP_URL}?id=${artistId}&entity=album&limit=${limit}&country=${country}`;
  const data = await safeFetchJSON<{ results: (RawAlbum | RawArtist)[] }>(url);
  return Array.isArray(data?.results) ? data.results.filter((r) => r.wrapperType === 'collection').map(toAlbum) : null;
}

export async function lookupArtistSongs(artistId: string, country = 'us'): Promise<Track[] | null> {
  const url = `${LOOKUP_URL}?id=${artistId}&entity=song&limit=${MAX_SEARCH_TRACKS}&sort=recent&country=${country}`;
  const data = await safeFetchJSON<{ results: (RawTrack | RawArtist)[] }>(url);
  if (!Array.isArray(data?.results)) return null;
  const tracks = data.results.filter((result) => result.wrapperType === 'track').map(toTrack);
  return interleaveTrackResults([tracks], MAX_SEARCH_TRACKS);
}

export async function lookupArtistArtwork(ids: string[]): Promise<Record<string, string> | null> {
  const url = `${LOOKUP_URL}?id=${ids.join(',')}&entity=album&limit=1`;
  const data = await safeFetchJSON<{ results: (RawAlbum | RawArtist)[] }>(url);
  if (!Array.isArray(data?.results)) return null;
  return Object.fromEntries(data.results.flatMap((result) =>
    result.wrapperType === 'collection' && result.artworkUrl100
      ? [[String(result.artistId), artworkSrc(result.artworkUrl100, 200)]]
      : [],
  ));
}

export async function lookupTracks(ids: string[], country = 'us'): Promise<Track[] | null> {
  const url = `${LOOKUP_URL}?id=${ids.join(',')}&country=${country}`;
  const data = await safeFetchJSON<{ results: RawTrack[] }>(url);
  return Array.isArray(data?.results)
    ? data.results.filter((result) => result.wrapperType === 'track' && result.kind === 'song').map(toTrack)
    : null;
}

export async function fetchTopSongs(country: string): Promise<Track[] | null> {
  const url = `${CHARTS_BASE_URL}/${country}/music/most-played/${MUSIC_CHART_LIMIT}/songs.json`;
  const data = await safeFetchJSON<ChartFeedResponse<RawChartSong>>(url);
  return Array.isArray(data?.feed?.results) ? data.feed.results.map(chartSongToTrack) : null;
}

export async function fetchTopAlbums(country: string): Promise<Album[] | null> {
  const url = `${CHARTS_BASE_URL}/${country}/music/most-played/${MUSIC_CHART_LIMIT}/albums.json`;
  const data = await safeFetchJSON<ChartFeedResponse<RawChartAlbum>>(url);
  return Array.isArray(data?.feed?.results) ? data.feed.results.map(chartAlbumToAlbum) : null;
}

// Lookup by collectionId with entity=song returns the album's own record
// (wrapperType 'collection') *plus* every track on it in one response —
// this is what powers the album detail page's tracklist.
export async function lookupAlbum(albumId: string, limit = 25, country = 'us'): Promise<{ album: Album; tracks: Track[] } | null | undefined> {
  const url = `${LOOKUP_URL}?id=${albumId}&entity=song&limit=${limit}&country=${country}`;
  const data = await safeFetchJSON<{ results: (RawAlbum | RawTrack)[] }>(url);
  if (!Array.isArray(data?.results)) return null;
  const results = data.results;
  const albumRaw = results.find((r): r is RawAlbum => r.wrapperType === 'collection');
  if (!albumRaw) return undefined;
  const tracks = (results.filter((r) => r.wrapperType === 'track') as RawTrack[]).map(toTrack);
  return { album: toAlbum(albumRaw), tracks };
}
