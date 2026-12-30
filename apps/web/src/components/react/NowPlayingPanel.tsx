import { useEffect, useState, useSyncExternalStore } from 'react';
import { OPEN_QUEUE_EVENT, PLAY_QUEUE_ITEM_EVENT, dispatchAddToPlaylistRequest, type PlayTrackDetail } from '../../lib/events';
import { thumbSrc } from '../../lib/format';
import { getDisplayArtists } from '../../lib/artist-display';
import { addQueuedTrack, readInitialQueue, readQueue, removeQueuedTrack, subscribeQueue, trackSnapshot } from '../../lib/play-queue';
import { setTrackFavorite } from '../../lib/favorite-mutation.client';
import { isCatalogId, withCatalogReturn } from '../../lib/catalog-navigation';
import { withStorefront } from '../../lib/storefront';
import PlayerArtwork, { panelCoverSize } from './PlayerArtwork';
import ArtistNames from './ArtistNames';
import '../../styles/now-playing.css';

export default function NowPlayingPanel() {
  const { tracks, index, searching } = useSyncExternalStore(subscribeQueue, readQueue, readInitialQueue);
  const [queueOpen, setQueueOpen] = useState(false);
  const [message, setMessage] = useState('');
  const current = tracks[index];
  const next = tracks[index + 1];

  useEffect(() => {
    const open = () => setQueueOpen((visible) => !visible);
    const close = () => setQueueOpen(false);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener(OPEN_QUEUE_EVENT, open);
    document.addEventListener('astro:before-swap', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener(OPEN_QUEUE_EVENT, open);
      document.removeEventListener('astro:before-swap', close);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  const queueTracks = tracks.slice(index + 1);
  const queueItems = (preview: boolean) => (preview ? queueTracks.slice(0, 1) : queueTracks).map((track, offset) => (
    <QueueRow key={`${index + offset + 1}:${track.id}`} track={track} position={index + offset + 1}
      announce={setMessage} closeQueue={() => setQueueOpen(false)} />
  ));

  return (
    <>
      <aside className="now-playing-col" aria-label="Now playing">
        <div className="np">
          <h2 className="np__label"><span className="np__dot" aria-hidden="true" />Now playing</h2>
          {current ? <>
            <PlayerArtwork key={current.id} artwork={current.artwork} size={panelCoverSize} className="np__art" />
            <p className="np__title">{current.title}</p>
            <ArtistNames className="np__artist" name={current.artist} artistId={current.artistId} country={current.country} />
            <section className="np__card" aria-label="About the artist">
              <h3>About the artist</h3>
              <ArtistNames name={current.artist} artistId={current.artistId} country={current.country} />
            </section>
            <section className="np__card" aria-label="Next in queue">
              <header>
                <h3>Next in queue</h3>
                <button className="queue-link" type="button" onClick={() => setQueueOpen(true)}>View queue</button>
              </header>
              {next ? <ul className="queue-list">{queueItems(true)}</ul>
                : <p className="queue-note">{searching ? 'Finding related songs…' : 'No tracks queued.'}</p>}
            </section>
          </> : <p className="np__placeholder">Pick a song to start listening.</p>}
        </div>
      </aside>
      {queueOpen && (
        <section className="queue-panel" role="dialog" aria-label="Queue">
          <header className="queue-panel__header">
            <h2>Queue</h2>
            <button type="button" className="queue-panel__close" aria-label="Close queue" onClick={() => setQueueOpen(false)}>×</button>
          </header>
          {current && <div className="queue-current"><h3>Now playing</h3><TrackLabel track={current} /></div>}
          <h3>Next up</h3>
          {queueTracks.length ? <ul className="queue-list">{queueItems(false)}</ul>
            : <p className="queue-note">{searching ? 'Finding related songs…' : 'No tracks queued.'}</p>}
        </section>
      )}
      <p className="visually-hidden" role="status">{message}</p>
    </>
  );
}

function QueueRow({ track, position, closeQueue, announce }: {
  track: PlayTrackDetail;
  position: number;
  closeQueue: () => void;
  announce: (message: string) => void;
}) {
  const valid = isCatalogId(track.id);
  const id = encodeURIComponent(track.id);
  const artist = getDisplayArtists(track.artist, track.artistId, track.country)[0];
  const returnTo = window.location.pathname + window.location.search;
  const link = (path: string) => withCatalogReturn(withStorefront(path, track.country), returnTo);
  const albumHref = isCatalogId(track.albumId) ? link(`/album/${track.albumId}`)
    : valid && track.album ? link(`/track/${id}?open=album`) : undefined;

  function measureTitle(button: HTMLButtonElement) {
    const title = button.querySelector<HTMLElement>('.queue-track-title');
    const text = title?.firstElementChild;
    if (!title || !text) return;
    const overflow = Math.ceil(text.getBoundingClientRect().width - title.getBoundingClientRect().width);
    title.toggleAttribute('data-overflow', overflow > 0);
    if (overflow <= 0) return;
    title.style.setProperty('--title-shift', `${-overflow}px`);
    title.style.setProperty('--title-duration', `${Math.max(5, overflow / 28 + 2)}s`);
  }

  return <li className="queue-row">
    <button className="queue-row__play" type="button"
      onPointerEnter={(event) => measureTitle(event.currentTarget)}
      onFocus={(event) => measureTitle(event.currentTarget)}
      onClick={() => window.dispatchEvent(new CustomEvent(PLAY_QUEUE_ITEM_EVENT, { detail: position }))}>
      <TrackLabel track={track} />
    </button>
    <details className="queue-options">
      <summary aria-label={`More options for ${track.title}`}>⋯</summary>
      <div className="queue-options__list" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>
        <button type="button" onClick={() => {
          closeQueue();
          dispatchAddToPlaylistRequest({ ...track, artistId: track.artistId ?? '' });
        }}>Add to playlist</button>
        <button type="button" onClick={() => {
          void setTrackFavorite(trackSnapshot(track), true, false).then((saved) => {
            announce(saved ? `Saved ${track.title} to favorites.` : 'Could not save this song.');
          });
        }}>Add to favorite songs</button>
        <button type="button" onClick={() => { removeQueuedTrack(position); announce(`Removed ${track.title} from queue.`); }}>Remove from queue</button>
        <button type="button" onClick={() => { addQueuedTrack(track); announce(`Added ${track.title} to the end of the queue.`); }}>Add to queue</button>
        {valid && <a href={link(`/radio/${id}`)}>Go to song radio</a>}
        {artist && <a href={withCatalogReturn(artist.href, returnTo)}>Go to artist</a>}
        {albumHref && <a href={albumHref}>Go to album</a>}
        {valid && <a href={link(`/track/${id}#credits`)}>View credits</a>}
      </div>
    </details>
  </li>;
}

function TrackLabel({ track }: { track: PlayTrackDetail }) {
  return <span className="queue-track-label">
    <img src={thumbSrc(track.artwork)} alt="" width={36} height={36} loading="lazy" />
    <span>
      <strong className="queue-track-title"><span>{track.title}</span></strong>
      <small>{track.artist}</small>
    </span>
  </span>;
}
