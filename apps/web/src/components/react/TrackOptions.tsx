import { useEffect, useId, useRef, useState, type ToggleEvent } from 'react';
import { getDisplayArtists } from '../../lib/artist-display';
import { isCatalogId, withCatalogReturn } from '../../lib/catalog-navigation';
import { dispatchAddToPlaylistRequest, type PlayTrackDetail } from '../../lib/events';
import { setTrackFavorite } from '../../lib/favorite-mutation.client';
import { addQueuedTrack, trackSnapshot } from '../../lib/play-queue';
import { withStorefront } from '../../lib/storefront';
import '../../styles/track-options.css';

export function hasOpenTrackOptions() {
  return Boolean(document.querySelector('.track-options__list:popover-open'));
}

interface Props {
  track: PlayTrackDetail;
  placement?: 'side' | 'above';
  onAddToPlaylist?: () => void;
  onRemove?: () => void;
}

export default function TrackOptions({ track, placement = 'side', onAddToPlaylist, onRemove }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const label = `More options for ${track.title}`;

  useEffect(() => {
    if (!open || !panel.current) return;
    const popover = panel.current;
    const close = () => { if (popover.matches(':popover-open')) popover.hidePopover(); };
    const scroll = (event: Event) => { if (event.target !== popover) close(); };
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('astro:before-swap', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('astro:before-swap', close);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  function toggle(event: ToggleEvent<HTMLDivElement>) {
    const popover = event.currentTarget;
    const visible = event.newState === 'open';
    setOpen(visible);
    popover.toggleAttribute('data-positioned', visible);
    if (!visible || !trigger.current) return;

    const gap = 8;
    const bounds = trigger.current.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const { offsetWidth, offsetHeight } = popover;
    const left = placement === 'side' ? bounds.left - offsetWidth - gap : bounds.right - offsetWidth;
    const top = placement === 'side' ? bounds.top : bounds.top - offsetHeight - gap;
    popover.style.left = `${Math.max(gap, Math.min(left, clientWidth - offsetWidth - gap))}px`;
    popover.style.top = `${Math.max(gap, Math.min(top, clientHeight - offsetHeight - gap))}px`;
  }

  function close() {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }

  const valid = isCatalogId(track.id);
  const artist = getDisplayArtists(track.artist, track.artistId, track.country)[0];
  const returnTo = open ? window.location.pathname + window.location.search : '/';
  const link = (path: string) => withCatalogReturn(withStorefront(path, track.country), returnTo);
  const albumHref = isCatalogId(track.albumId) ? link(`/album/${track.albumId}`)
    : valid && track.album ? link(`/track/${track.id}?open=album`) : undefined;

  return (
    <>
      <button ref={trigger} className="track-options__trigger" type="button" popoverTarget={id}
        aria-expanded={open} aria-label={label} title={label}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.65" /><circle cx="12" cy="12" r="1.65" /><circle cx="19" cy="12" r="1.65" />
        </svg>
      </button>
      <div ref={panel} id={id} className="track-options__list" popover="auto" role="group" aria-label={`Actions for ${track.title}`} onToggle={toggle}>
        <button type="button" onClick={() => {
          close();
          onAddToPlaylist?.();
          dispatchAddToPlaylistRequest({ ...track, artistId: track.artistId ?? '' });
        }}>Add to playlist</button>
        <button type="button" onClick={() => {
          close();
          setMessage('');
          void setTrackFavorite(trackSnapshot(track), true, false).then((saved) => {
            setMessage(saved ? `Saved ${track.title} to favorites.` : 'Could not save this song.');
          });
        }}>Add to favorite songs</button>
        {onRemove && <button type="button" onClick={() => { close(); onRemove(); }}>Remove from queue</button>}
        <button type="button" onClick={() => {
          close();
          addQueuedTrack(track);
          setMessage(`Added ${track.title} to the end of the queue.`);
        }}>Add to queue</button>
        {valid && <a href={link(`/radio/${track.id}`)} onClick={close}>Go to song radio</a>}
        {artist && <a href={withCatalogReturn(artist.href, returnTo)} onClick={close}>Go to artist</a>}
        {albumHref && <a href={albumHref} onClick={close}>Go to album</a>}
        {valid && <a href={link(`/track/${track.id}#credits`)} onClick={close}>View credits</a>}
      </div>
      <span className="visually-hidden" role="status">{message}</span>
    </>
  );
}
