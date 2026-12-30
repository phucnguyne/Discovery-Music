import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { navigate } from 'astro:transitions/client';
import type { SearchSuggestions, Track } from '@music/types';
import { dispatchPlayTrack } from '../../lib/events';
import { artistHref } from '../../lib/artist-display';
import { isCatalogId, withCatalogReturn } from '../../lib/catalog-navigation';
import { api } from '../../lib/api';
import { thumbSrc } from '../../lib/format';
import { clearSearches, recentSearches, rememberSearch, subscribeSearches } from '../../lib/search-history.client';
import { playableTrack } from '../../lib/play-queue';
import { resolveArtistArtwork } from '../../lib/artist-artwork.client';

interface Props {
  resultsPath?: string;
  placeholder?: string;
}

export default function SearchBar({ resultsPath = '/search', placeholder = 'Search songs, artists…' }: Props) {
  const [history, setHistory] = useState<string[]>([]);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<SearchSuggestions | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const query = term.trim();
  const artists = results?.artists ?? [];
  const tracks = results?.tracks ?? [];
  const resultsHref = `${resultsPath}?q=${encodeURIComponent(query)}`;
  const showHistory = open && !query && history.length > 0;
  const expanded = open && artists.length + tracks.length > 0;
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    setResults(null);
    setActiveIndex(-1);
    setError(false);
    setLoading(false);
    if (query.length < 2) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const data = await api.suggestions(query, controller.signal);
        if (controller.signal.aborted) return;
        setResults(data);
        void resolveArtistArtwork(data.artists).then((covers) => {
          if (controller.signal.aborted) return;
          setResults({ ...data, artists: data.artists.map((artist) => ({
            ...artist, coverUrl: covers.get(artist.id) ?? artist.coverUrl,
          })) });
        });
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, retry]);

  useEffect(() => {
    function close() {
      setOpen(false);
      setActiveIndex(-1);
    }
    document.addEventListener('astro:before-swap', close);
    return () => document.removeEventListener('astro:before-swap', close);
  }, []);

  useEffect(() => {
    const refresh = () => setHistory(recentSearches());
    refresh();
    return subscribeSearches(refresh);
  }, []);

  function handleKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (showHistory || artists.length + tracks.length > 0)) {
      event.preventDefault();
      const count = showHistory ? history.length : artists.length + tracks.length + 1;
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next = activeIndex < 0 && direction < 0 ? count - 1 : (activeIndex + direction + count) % count;
      setActiveIndex(next);
      setOpen(true);
      requestAnimationFrame(() => list.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' }));
    } else if (event.key === 'Enter' && (query || showHistory)) {
      event.preventDefault();
      const option = (expanded || showHistory) && activeIndex >= 0
        ? list.current?.querySelectorAll<HTMLElement>('[role="option"]')[activeIndex]
        : null;
      if (option) option.click();
      else if (query) { rememberSearch(query); void navigate(resultsHref); }
    }
  }

  function play(track: Track) {
    if (!track.previewUrl) return;
    const queue = tracks.filter((item) => item.previewUrl).map((item) => playableTrack(item));
    const queueIndex = queue.findIndex((item) => item.id === track.id);
    const selected = queue[queueIndex];
    if (!selected) return;
    rememberSearch(query);
    dispatchPlayTrack({ ...selected, queue, queueIndex, searchQuery: query });
    setOpen(false);
    setActiveIndex(-1);
  }

  return (
    <div className="searchbar" role="search" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }}>
      <svg className="searchbar__icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
        <line x1="16.4" y1="16.4" x2="21" y2="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <input
        ref={input}
        type="text"
        inputMode="search"
        role="combobox"
        data-shortcut-search
        autoComplete="off"
        value={term}
        maxLength={200}
        placeholder={placeholder}
        onChange={(event) => {
          setTerm(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeys}
        aria-label="Search songs and artists"
        aria-autocomplete="list"
        aria-expanded={expanded || showHistory}
        aria-controls={expanded || showHistory ? listId : undefined}
        aria-activedescendant={(expanded || showHistory) && activeIndex >= 0 ? optionId(activeIndex) : undefined}
      />
      {loading && <span className="searchbar__spinner" aria-hidden="true" />}
      {term && <button className="searchbar__clear" type="button" aria-label="Clear search" onClick={() => {
        setTerm('');
        input.current?.focus();
      }}>×</button>}
      <span className="visually-hidden" role="status">
        {loading ? 'Loading search suggestions' : expanded ? `${artists.length + tracks.length} suggestions available` : ''}
      </span>

      {open && error && (
        <div className="searchbar__results searchbar__error">
          <p role="alert">Search suggestions could not be loaded.</p>
          <button type="button" onClick={() => setRetry((attempt) => attempt + 1)}>Try again</button>
        </div>
      )}

      {showHistory && <div className="searchbar__results">
        <div className="searchbar__history-head">
          <strong>Recent searches</strong>
          <button type="button" onClick={() => { setActiveIndex(-1); clearSearches(); input.current?.focus(); }}>
            Clear all searches
          </button>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label="Recent searches">
          {history.map((previous, index) => (
            <a key={previous} role="option" id={optionId(index)} aria-selected={activeIndex === index}
              href={`${resultsPath}?q=${encodeURIComponent(previous)}`}
              onClick={() => { rememberSearch(previous); setTerm(previous); }}>
              <span className="searchbar__results-title">{previous}</span>
            </a>
          ))}
        </div>
      </div>}

      {expanded && (
        <div ref={list} className="searchbar__results" id={listId} role="listbox" aria-label="Search suggestions">
          {artists.length > 0 && (
            <div role="group" aria-label="Artists">
              <p className="searchbar__group" aria-hidden="true">Artists</p>
              {artists.map((artist, index) => (
                <a key={artist.id} role="option" id={optionId(index)} aria-selected={activeIndex === index}
                  tabIndex={-1} onClick={() => rememberSearch(query)} href={withCatalogReturn(artistHref(artist.name, artist.id), resultsHref)}>
                  <span className="searchbar__avatar" aria-hidden="true">
                    {artist.name.slice(0, 1)}
                    {artist.coverUrl && <img src={thumbSrc(artist.coverUrl)} alt="" width={34} height={34}
                      onError={(event) => { event.currentTarget.hidden = true; }} />}
                  </span>
                  <span className="searchbar__results-title">{artist.name}</span>
                </a>
              ))}
            </div>
          )}
          {tracks.length > 0 && (
            <div role="group" aria-label="Songs">
              <p className="searchbar__group" aria-hidden="true">Songs</p>
              {tracks.map((track, index) => {
                const position = artists.length + index;
                const content = (
                  <>
                    <img src={thumbSrc(track.coverUrl)} alt="" width={34} height={34} loading="lazy" />
                    <span className="searchbar__results-meta">
                      <span className="searchbar__results-title">{track.title}</span>
                      <span className="searchbar__results-artist">{track.artistName}</span>
                    </span>
                  </>
                );
                const option = {
                  role: 'option',
                  id: optionId(position),
                  'aria-selected': activeIndex === position,
                  tabIndex: -1,
                };
                return track.previewUrl
                  ? <button key={track.id} type="button" {...option} onClick={() => play(track)} aria-label={`Play preview: ${track.title} by ${track.artistName}`}>{content}<span aria-hidden="true">▶</span></button>
                  : <a key={track.id} {...option} href={isCatalogId(track.id) ? withCatalogReturn(`/track/${track.id}`, resultsHref) : resultsHref} onClick={() => rememberSearch(query)}>{content}</a>;
              })}
            </div>
          )}
          <a className="searchbar__see-all" role="option" id={optionId(artists.length + tracks.length)}
            aria-selected={activeIndex === artists.length + tracks.length} tabIndex={-1} href={resultsHref} onClick={() => rememberSearch(query)}>
            See all results for “{query}”
          </a>
        </div>
      )}

      <style>{`
        .searchbar__history-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; font-size: .8rem; }
        .searchbar__history-head button { width: auto; color: var(--amber); padding: 4px; font-size: .75rem; }
        .searchbar__history-head button:hover { text-decoration: underline; }
        .searchbar { position: relative; width: 100%; max-width: 420px; }
        .searchbar__icon { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); color: var(--ash-dim); pointer-events: none; }
        .searchbar input {
          width: 100%; background: var(--ink-raised); border: 1px solid var(--line); color: var(--paper);
          border-radius: 999px; padding: 10px 64px 10px 38px; font-size: 0.88rem;
        }
        .searchbar input::placeholder { color: var(--ash-dim); }
        .searchbar input:focus { border-color: var(--amber-dim); }
        .searchbar__spinner, .searchbar__clear { position: absolute; top: 50%; transform: translateY(-50%); }
        .searchbar__spinner {
          right: 40px; width: 14px; height: 14px; border-radius: 50%;
          border: 2px solid var(--line); border-top-color: var(--amber);
          animation: spin-search 0.7s linear infinite; pointer-events: none;
        }
        .searchbar__clear { right: 8px; width: 28px; height: 28px; border-radius: 50%; color: var(--ash); font-size: 1.25rem; }
        .searchbar__clear:hover { background: var(--ink-soft); color: var(--paper); }
        @keyframes spin-search { to { transform: translateY(-50%) rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .searchbar__spinner { animation: none; } }
        .searchbar__results {
          position: absolute; top: calc(100% + 8px); left: 0; right: 0;
          background: var(--ink-raised); border: 1px solid var(--line); border-radius: var(--radius-m);
          padding: 6px; box-shadow: var(--shadow-card); z-index: 50; max-height: 360px; overflow: auto;
        }
        .searchbar__results [role="option"] {
          display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px; border-radius: var(--radius-s); text-align: left; color: var(--ash);
        }
        .searchbar__results [role="option"]:hover, .searchbar__results [aria-selected="true"] { background: var(--ink-soft); color: var(--paper); }
        .searchbar__results img, .searchbar__avatar { width: 34px; height: 34px; border-radius: 6px; flex: none; object-fit: cover; }
        .searchbar__avatar { position: relative; display: grid; place-items: center; color: var(--amber); background: var(--ink-soft); }
        .searchbar__avatar img { position: absolute; inset: 0; }
        .searchbar__results-meta { min-width: 0; flex: 1; }
        .searchbar__results-title, .searchbar__results-artist { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .searchbar__results-title { font-size: 0.85rem; font-weight: 600; color: var(--paper); }
        .searchbar__results-artist, .searchbar__group { font-size: 0.75rem; color: var(--ash); }
        .searchbar__group { padding: 6px 8px 0; }
        .searchbar__results .searchbar__see-all { justify-content: center; font-size: 0.78rem; color: var(--amber); }
        .searchbar__error { padding: 12px; font-size: 0.8rem; color: var(--danger); }
        .searchbar__error button { text-decoration: underline; }
      `}</style>
    </div>
  );
}
