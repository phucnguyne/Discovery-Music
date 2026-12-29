// src/lib/favorite-button.client.ts
// Loaded once from Layout.astro, same pattern as playing-indicator.client.
import { api } from './api';
import { setTrackFavorite, subscribeFavorites } from './favorite-mutation.client';

// Runs after every Astro view transition ('astro:page-load' fires once on
// the initial load too), since each navigation renders a fresh batch of
// [data-favorite-button] elements that haven't been checked yet — one
// request covers every track visible on the page instead of one per track.
export function syncFavoriteButtons(buttons: Iterable<HTMLButtonElement>) {
  const elements = [...buttons];
  const trackIds = [...new Set(elements.map((b) => b.dataset.trackId).filter((id): id is string => Boolean(id)))];
  if (trackIds.length === 0) return;

  api.checkFavorites(trackIds).then((favoritedIds) => {
    const favoritedSet = new Set(favoritedIds);
    elements.forEach((btn) => {
      if (btn.dataset.trackId && !btn.dataset.favoriteChanged) {
        btn.setAttribute('aria-pressed', String(favoritedSet.has(btn.dataset.trackId)));
      }
    });
  });
}

document.addEventListener('astro:page-load', () => {
  syncFavoriteButtons(document.querySelectorAll<HTMLButtonElement>('[data-favorite-button]'));
});

subscribeFavorites(({ id, favorited }) => {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-favorite-button]')) {
    if (button.dataset.trackId === id) {
      button.setAttribute('aria-pressed', String(favorited));
      button.dataset.favoriteChanged = 'true';
    }
  }
});

document.addEventListener('click', (event) => {
  const button = (event.target as Element)?.closest<HTMLButtonElement>('[data-favorite-button]');
  const id = button?.dataset.trackId;
  if (!button || !id) return;
  const track = button.dataset;
  const current = button.getAttribute('aria-pressed') === 'true';
  void setTrackFavorite({
    id, title: track.title ?? '', artistId: track.artistId ?? '', artistName: track.artist ?? '',
    albumTitle: track.album || undefined, coverUrl: track.artwork ?? '', previewUrl: track.preview || undefined,
    durationMs: track.duration ? Number(track.duration) : undefined, genre: track.genre || undefined,
  }, !current, current);
});
