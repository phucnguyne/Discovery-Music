import { CACHE_TTL_MS } from '@music/config';
import { MUSIC_CHART_PAGE_SIZE, type MusicChartKind, type MusicChartPage, type Track } from '@music/types';
import { cachedSource } from './cache.js';
import { fetchTopAlbums, fetchTopSongs, lookupTracks } from './itunes-provider.js';

function rankedSongs(country: string) {
  return cachedSource(`apple-chart:songs:${country}`, CACHE_TTL_MS.charts, () => fetchTopSongs(country));
}

function rankedAlbums(country: string) {
  return cachedSource(`apple-chart:albums:${country}`, CACHE_TTL_MS.charts, () => fetchTopAlbums(country));
}

export async function enrichSongs(tracks: Track[], country: string): Promise<Track[]> {
  if (tracks.length === 0) return [];
  const ids = tracks.map(({ id }) => id);
  const details = await cachedSource(`apple-chart:track-details:${country}:${[...ids].sort().join(',')}`, CACHE_TTL_MS.charts, () =>
    lookupTracks(ids, country),
  );
  const byId = new Map((details ?? []).map((track) => [track.id, track]));
  return tracks.map((track) => {
    const detail = byId.get(track.id);
    return detail
      ? { ...detail, coverUrl: detail.coverUrl || track.coverUrl, viewUrl: track.viewUrl ?? detail.viewUrl }
      : track;
  });
}

const artistKey = (name: string) => name.normalize('NFC').trim().toLowerCase();

async function chartArtists(songs: Track[], country: string, offset: number) {
  const byName = new Map<string, { leadSong: Track; chartSongs: number }>();
  for (const song of songs) {
    const key = artistKey(song.artistName);
    if (!key) continue;
    const artist = byName.get(key);
    if (artist) artist.chartSongs += 1;
    else byName.set(key, { leadSong: song, chartSongs: 1 });
  }
  // Keep the best-ranked song first when two artists have the same count.
  const ranked = [...byName.entries()].sort(([, a], [, b]) => b.chartSongs - a.chartSongs);
  const visible = ranked.slice(offset, offset + MUSIC_CHART_PAGE_SIZE);
  const enriched = await enrichSongs(visible.map(([, { leadSong }]) => leadSong), country);
  return {
    items: visible.map(([key, { leadSong, chartSongs }], index) => {
      const song = enriched[index];
      return {
        key,
        artistId: song && artistKey(song.artistName) === key ? song.artistId : '',
        name: leadSong.artistName,
        artwork: leadSong.coverUrl,
        chartSongs,
      };
    }),
    total: ranked.length,
  };
}

function pageInfo(offset: number, total: number) {
  const next = offset + MUSIC_CHART_PAGE_SIZE;
  return { offset, total, nextOffset: next < total ? next : null };
}

export async function musicChart(kind: MusicChartKind, country: string, offset: number): Promise<MusicChartPage | null> {
  if (kind === 'albums') {
    const albums = await rankedAlbums(country);
    return albums ? { kind, items: albums.slice(offset, offset + MUSIC_CHART_PAGE_SIZE), ...pageInfo(offset, albums.length) } : null;
  }

  const songs = await rankedSongs(country);
  if (!songs) return null;
  if (kind === 'songs') {
    const items = await enrichSongs(songs.slice(offset, offset + MUSIC_CHART_PAGE_SIZE), country);
    return { kind, items, ...pageInfo(offset, songs.length) };
  }

  const { items, total } = await chartArtists(songs, country, offset);
  return { kind, items, ...pageInfo(offset, total) };
}

export async function recentChartAlbums(country: string) {
  const albums = await rankedAlbums(country);
  return albums
    ?.slice(0, 50)
    .sort((a, b) => (Date.parse(b.releaseDate ?? '') || 0) - (Date.parse(a.releaseDate ?? '') || 0))
    .slice(0, 10) ?? null;
}
