import { useEffect, useState } from 'react';
import type { MostPlayedTrack } from '@music/types';
import { api } from '../../lib/api';
import TrackListItem from './TrackListItem';

export default function MostPlayedList() {
  const [tracks, setTracks] = useState<MostPlayedTrack[]>([]);
  const [favorites, setFavorites] = useState<Set<string>>(new Set());
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  async function load(offset: number, signal?: AbortSignal) {
    setLoading(true);
    setError(false);
    try {
      const page = await api.mostPlayed(offset);
      if (signal?.aborted) return;
      setTracks((current) => offset ? [...current, ...page.tracks.filter(({ id }) => !current.some((track) => track.id === id))] : page.tracks);
      setHasMore(page.hasMore);
      const ids = await api.checkFavorites(page.tracks.map(({ id }) => id));
      if (!signal?.aborted) setFavorites((current) => new Set([...current, ...ids]));
    } catch {
      if (!signal?.aborted) setError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void api.me().then((user) => {
      if (controller.signal.aborted) return;
      if (!user) window.location.assign('/login');
      else void load(0, controller.signal);
    });
    return () => controller.abort();
  }, []);

  return <div className="section">
    <div className="track-list">
      {tracks.map((track, i) => <TrackListItem key={track.id} track={track} index={i + 1}
        initialFavorited={favorites.has(track.id)} metaOverride={`${track.playCount} ${track.playCount === 1 ? 'play' : 'plays'}`} />)}
    </div>
    {loading && <p role="status" className="empty-state">Loading your plays…</p>}
    {error && <p role="alert" className="empty-state">Could not load your plays.</p>}
    {!loading && !error && tracks.length === 0 && <p className="empty-state">Play a song to start your personal chart.</p>}
    {!loading && (hasMore || error) && <button className="pill" onClick={() => void load(tracks.length)}>{error ? 'Try again' : 'Load more tracks'}</button>}
  </div>;
}
