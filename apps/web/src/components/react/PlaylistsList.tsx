import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { PlaylistSummary, Track } from '@music/types';

export default function PlaylistsList() {
  const [playlists, setPlaylists] = useState<PlaylistSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [suggestions, setSuggestions] = useState<Track[]>([]);
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [seedId, setSeedId] = useState('');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const choices = [...new Map([...suggestions, ...searchResults].filter((track) => track.artistName)
    .map((track) => [track.id, track])).values()];
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.me().then((user) => {
      if (cancelled) return;
      if (!user) {
        window.location.href = '/login';
        return;
      }
      void Promise.allSettled([api.recentlyPlayed(), api.favorites()]).then((results) => {
        if (!cancelled) setSuggestions(results.flatMap<Track>((result) => result.status === 'fulfilled' ? result.value.slice(0, 6) : []));
      });
      return api.playlistPage().then((page) => {
        if (cancelled) return;
        setPlaylists(page.playlists);
        setCursor(page.nextCursor);
      });
    }).catch(() => {
      if (!cancelled) setError('Could not load your playlists. Reload to try again.');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await api.playlistPage(cursor);
      setPlaylists((rows) => [...(rows ?? []), ...page.playlists]);
      setCursor(page.nextCursor);
    } catch {
      setError('Could not load more playlists. Try again.');
    } finally {
      setLoadingMore(false);
    }
  }

  async function searchTracks() {
    if (!query.trim() || searching) return;
    setSearching(true);
    setError(null);
    try {
      const result = await api.searchTracks(query.trim(), 0);
      setSearchResults(result.tracks);
      if (!result.tracks.some((track) => track.artistName)) setError('No songs found. Try a different title or artist.');
    } catch {
      setError('Could not search for songs.');
    } finally {
      setSearching(false);
    }
  }

  async function handleCreate(e: { preventDefault(): void }) {
    e.preventDefault();
    const firstTrack = choices.find((track) => track.id === seedId);
    if (!newName.trim() || !firstTrack || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await api.createPlaylist(newName.trim(), firstTrack);
      setPlaylists((prev) => [created, ...(prev ?? [])]);
      setNewName('');
      setSeedId('');
    } catch {
      setError('Could not create your playlist.');
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      await api.deletePlaylist(id);
      setPlaylists((prev) => prev?.filter((p) => p.id !== id) ?? null);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="playlists-page">
      <form className="playlists-create" onSubmit={handleCreate}>
        <input
          type="text"
          placeholder="New playlist name"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          maxLength={100}
        />
        <label className="playlist-seed">
          <span>First song</span>
          <select aria-label="First song" value={seedId} onChange={(event) => setSeedId(event.target.value)} required>
            <option value="">Choose a song</option>
            {choices.map((track) => <option key={track.id} value={track.id}>{track.title} — {track.artistName}</option>)}
          </select>
        </label>
        <div className="playlist-search">
          <input type="search" aria-label="Search for a first song" placeholder="Search for a song" maxLength={200}
            value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchTracks(); } }} />
          <button type="button" onClick={() => void searchTracks()} disabled={searching || !query.trim()}>
            {searching ? 'Searching…' : 'Find song'}
          </button>
        </div>
        {!suggestions.length && <p className="list-status">Search for a song to start your playlist.</p>}
        <button type="submit" disabled={!newName.trim() || !seedId || creating || playlists === null}>
          {creating ? 'Creating…' : 'Create playlist'}
        </button>
      </form>

      {error && <p className="list-status" role="alert">{error}</p>}
      {playlists === null ? (
        !error && <p className="list-status">Loading…</p>
      ) : playlists.length === 0 ? (
        <p className="list-status">No playlists yet — create your first one above.</p>
      ) : (
        <ul className="playlists-grid">
          {playlists.map((p) => (
            <li key={p.id} className="playlist-card">
              <a href={`/playlists/${p.id}`} className="playlist-card__link">
                <span className="playlist-card__name">{p.name}</span>
                <span className="playlist-card__meta">
                  {p.trackCount} track{p.trackCount === 1 ? '' : 's'}
                </span>
              </a>
              <button
                type="button"
                className="playlist-card__delete"
                onClick={() => handleDelete(p.id)}
                disabled={deletingId === p.id}
                aria-label={`Delete ${p.name}`}
              >
                {deletingId === p.id ? '…' : '×'}
              </button>
            </li>
          ))}
        </ul>
      )}

      {cursor && (
        <button type="button" className="playlists-more" disabled={loadingMore} onClick={loadMore}>
          {loadingMore ? 'Loading…' : 'Load more playlists'}
        </button>
      )}

      <style>{`
        .playlist-seed { display: grid; gap: 5px; min-width: 0; font-size: .84rem; }
        .playlist-seed select { max-width: 100%; padding: 9px; border: 1px solid var(--line); border-radius: var(--radius-s); color: var(--paper); background: var(--ink-soft); }
        .playlist-search { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

        .playlists-page { display: flex; flex-direction: column; gap: 24px; }
        .playlists-create { display: flex; gap: 10px; max-width: 420px; }
        .playlists-create input {
          flex: 1; min-width: 0; background: var(--ink-raised); border: 1px solid var(--line); color: var(--paper);
          border-radius: var(--radius-s); padding: 10px 14px; font-size: 0.9rem;
        }
        .playlists-create button {
          font-size: 0.86rem; font-weight: 600; color: var(--ink-soft); background: var(--paper);
          border-radius: 999px; padding: 0 18px; white-space: nowrap; transition: opacity 0.15s ease;
        }
        .playlists-create button:disabled { opacity: 0.5; }
        .playlists-more { align-self: center; padding: 8px 16px; border: 1px solid var(--line); border-radius: 999px; }
        .list-status { font-size: 0.9rem; color: var(--ash); }
        .playlists-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
        .playlist-card {
          position: relative; background: var(--ink-soft); border: 1px solid var(--line); border-radius: var(--radius-m);
          transition: border-color 0.15s ease;
        }
        .playlist-card:hover { border-color: var(--amber-dim); }
        .playlist-card__link { display: flex; flex-direction: column; gap: 4px; padding: 16px; }
        .playlist-card__name { font-size: 0.98rem; font-weight: 600; color: var(--paper); }
        .playlist-card__meta { font-size: 0.78rem; color: var(--ash); font-family: var(--font-mono); }
        .playlist-card__delete {
          position: absolute; top: 10px; right: 10px; width: 24px; height: 24px; border-radius: 999px;
          display: grid; place-items: center; color: var(--ash-dim); font-size: 1rem; line-height: 1;
          opacity: 0; transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease;
        }
        .playlist-card:hover .playlist-card__delete { opacity: 1; }
        .playlist-card__delete:hover { color: var(--paper); background: var(--ink-raised); }
      `}</style>
    </div>
  );
}