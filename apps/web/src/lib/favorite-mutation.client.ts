import type { Track } from '@music/types';
import { MusicApiError } from '@music/api-client';
import { api } from './api';

interface FavoriteChange {
  id: string;
  favorited: boolean;
  confirmed: boolean;
}
interface PendingFavorite {
  confirmed: boolean;
  desired: boolean;
  request: Promise<boolean>;
}
const eventName = 'musicdisco:favorite-change';
const pending = new Map<string, PendingFavorite>();

export function subscribeFavorites(listener: (change: FavoriteChange) => void) {
  const handle = (event: Event) => listener((event as CustomEvent<FavoriteChange>).detail);
  window.addEventListener(eventName, handle);
  return () => window.removeEventListener(eventName, handle);
}

function publish(id: string, favorited: boolean, confirmed: boolean) {
  window.dispatchEvent(new CustomEvent<FavoriteChange>(eventName, { detail: { id, favorited, confirmed } }));
}

export function setTrackFavorite(track: Track, desired: boolean, initial: boolean) {
  const active = pending.get(track.id);
  if (active) {
    active.desired = desired;
    publish(track.id, desired, false);
    return active.request;
  }
  const change: PendingFavorite = { confirmed: initial, desired, request: Promise.resolve(false) };
  pending.set(track.id, change);
  change.request = Promise.resolve().then(async () => {
    try {
      while (change.desired !== change.confirmed) {
        const next = change.desired;
        if (next) await api.addFavorite(track);
        else await api.removeFavorite(track.id);
        change.confirmed = next;
      }
      publish(track.id, change.confirmed, true);
      return true;
    } catch (error) {
      publish(track.id, change.confirmed, false);
      if (error instanceof MusicApiError && error.status === 401) window.location.assign('/login');
      return false;
    } finally {
      pending.delete(track.id);
    }
  });
  publish(track.id, desired, false);
  return change.request;
}
