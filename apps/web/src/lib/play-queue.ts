import { MAX_QUEUE_EXCLUSIONS } from '@music/config';
import type { Track } from '@music/types';
import type { PlayTrackDetail } from './events';

interface Queue {
  tracks: PlayTrackDetail[];
  index: number;
  searching: boolean;
}
const emptyQueue: Queue = { tracks: [], index: 0, searching: false };
let queue = emptyQueue;
let revision = 0;
const removed = new Set<string>();
const listeners = new Set<() => void>();

export function readQueue() { return queue; }
export function readInitialQueue() { return emptyQueue; }
export function subscribeQueue(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(changes: Partial<Queue>) {
  queue = { ...queue, ...changes };
  listeners.forEach((listener) => listener());
}
export function replaceQueue(detail: PlayTrackDetail) {
  const { queue: source, queueIndex, ...track } = detail;
  const tracks = (source ?? []).filter(({ previewUrl }) => previewUrl);
  const original = queueIndex === undefined ? undefined : source?.[queueIndex];
  const position = original?.id === track.id ? tracks.indexOf(original) : tracks.findIndex(({ id }) => id === track.id);
  revision++;
  removed.clear();
  update({ tracks: position < 0 ? [track, ...tracks] : tracks, index: Math.max(position, 0), searching: false });
}
export function selectQueuedTrack(index: number) {
  const track = queue.tracks[index];
  if (track) update({ index });
  return track;
}
export function removeQueuedTrack(index: number) {
  const track = queue.tracks[index];
  if (!track || index <= queue.index) return;
  removed.add(track.id);
  update({ tracks: queue.tracks.filter((_, i) => i !== index) });
}
export function addQueuedTrack(track: PlayTrackDetail) {
  if (track.previewUrl) update({ tracks: [...queue.tracks, track] });
}
export function startQueueSearch() {
  const upcoming = queue.tracks.slice(queue.index).map(({ id }) => id);
  const played = queue.tracks.slice(0, queue.index).reverse().map(({ id }) => id);
  const excludedIds = [...new Set([...upcoming, ...[...removed].reverse(), ...played])]
    .filter((id) => /^\d{1,20}$/.test(id)).slice(0, MAX_QUEUE_EXCLUSIONS);
  const recentArtistIds = queue.tracks.slice(-5).flatMap(({ artistId }) => artistId && /^\d{1,20}$/.test(artistId) ? [artistId] : []);
  update({ searching: true });
  return { revision, excludedIds, recentArtistIds };
}
export function finishQueueSearch(requestRevision: number, tracks: PlayTrackDetail[]) {
  if (requestRevision !== revision) return;
  const ids = new Set([...removed, ...queue.tracks.map(({ id }) => id)]);
  const added = tracks.filter((track) => {
    if (!track.previewUrl || ids.has(track.id)) return false;
    ids.add(track.id);
    return true;
  });
  update({ tracks: [...queue.tracks, ...added], searching: false });
}
export function playableTrack(track: Track, country?: string): PlayTrackDetail {
  return {
    id: track.id, title: track.title, artist: track.artistName, artistId: track.artistId,
    album: track.albumTitle, albumId: track.albumId, artwork: track.coverUrl,
    previewUrl: track.previewUrl ?? '', durationMs: track.durationMs, genre: track.genre, country,
  };
}
export function trackSnapshot(track: PlayTrackDetail): Track {
  return {
    id: track.id, title: track.title, artistName: track.artist, artistId: track.artistId ?? '',
    albumTitle: track.album, albumId: track.albumId, coverUrl: track.artwork,
    previewUrl: track.previewUrl, durationMs: track.durationMs, genre: track.genre,
  };
}
