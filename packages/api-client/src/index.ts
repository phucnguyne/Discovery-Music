// packages/api-client/src/index.ts
//
// One typed surface over apps/api. Web calls this from Astro frontmatter
// (server-side) and from the React SearchBar island (browser-side); a
// future Expo app would import this exact same package.
import type {
  ApiResult,
  Album,
  Artist,
  ArtistProfile,
  ArtistTrackSort,
  FavoriteChartTrack,
  MusicChartKind,
  MusicChartPage,
  Genre,
  SearchSuggestions,
  ListeningEvent,
  RecentlyPlayedTrack,
  MostPlayedTrack,
  FavoriteTrack,
  FollowedArtist,
  PlaylistSummary,
  PlaylistPage,
  PlaylistDetail,
  SearchResults,
  Track,
  User,
} from '@music/types';
import { API_BASE_URL } from '@music/config';

export interface MusicApiClientOptions {
  baseUrl?: string;
  sessionBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class MusicApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

function withStorefront(path: string, country?: string) {
  if (!country) return path;
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}country=${encodeURIComponent(country)}`;
}

function snapshotTrack({ id, title, artistId, artistName, albumTitle, coverUrl, previewUrl, durationMs, genre }: Track) {
  return { trackId: id, title, artistId, artistName, albumTitle, coverUrl, previewUrl, durationMs, genre };
}

export function createMusicApiClient(options: MusicApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? API_BASE_URL;
  const doFetch = options.fetchImpl ?? fetch;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const isCatalog = path.startsWith('/catalog/');
    const requestBase = isCatalog ? baseUrl : options.sessionBaseUrl ?? baseUrl;
    const timeout = options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
    const signal = timeout && init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout ?? init?.signal;
    let res: Response;
    try {
      res = await doFetch(`${requestBase}${path}`, {
        credentials: isCatalog ? 'omit' : 'include',
        ...init,
        signal,
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...init?.headers,
        },
      });
    } catch {
      if (timeout?.aborted) throw new MusicApiError('The music service took too long to respond', 504);
      throw new MusicApiError('Could not reach the music service');
    }
    let body: ApiResult<T>;
    try {
      body = (await res.json()) as ApiResult<T>;
    } catch {
      if (timeout?.aborted) throw new MusicApiError('The music service took too long to respond', 504);
      throw new MusicApiError('The music service returned an invalid response', res.status);
    }
    if (!body.ok) throw new MusicApiError(body.error, res.status);
    return body.data;
  }

  return {
    search: (q: string) => request<SearchResults>(`/catalog/search?q=${encodeURIComponent(q)}`),
    suggestions: (q: string, signal?: AbortSignal) =>
      request<SearchSuggestions>(`/catalog/search/suggestions?q=${encodeURIComponent(q)}`, { signal, credentials: 'omit' }),
    artistArtwork: (ids: string[], signal?: AbortSignal) =>
      request<Record<string, string>>(`/catalog/artists/artwork?ids=${ids.join(',')}`, { signal, credentials: 'omit' }),
    searchTracks: (q: string, offset: number) =>
      request<{ tracks: Track[]; hasMore: boolean }>(
        `/catalog/search/tracks?q=${encodeURIComponent(q)}&offset=${offset}`,
      ),
    trending: (order?: 'chart') =>
      request<Track[]>(order === 'chart' ? '/catalog/charts/trending?order=chart' : '/catalog/charts/trending'),
    musicChart: (kind: MusicChartKind, country: string, offset = 0) =>
      request<MusicChartPage>(`/catalog/charts/rankings?${new URLSearchParams({ kind, country, offset: String(offset) })}`, { credentials: 'omit' }),
    favoriteChart: () => request<FavoriteChartTrack[]>('/catalog/charts/favorites'),
    newReleases: () => request<Album[]>('/catalog/charts/new-releases'),
    track: (id: string, country?: string) => request<Track>(withStorefront(`/catalog/tracks/${encodeURIComponent(id)}`, country)),
    genres: () => request<Genre[]>('/catalog/genres'),
    featuredGenres: () => request<Genre[]>('/catalog/genres/featured', { credentials: 'omit' }),
    relatedTracks: (id: string, country?: string, signal?: AbortSignal) =>
      request<{ seed: Track; tracks: Track[] }>(withStorefront(`/catalog/tracks/${encodeURIComponent(id)}/related`, country), { signal }),
    queueRecommendations: (id: string, country: string | undefined, input: { excludedIds: string[]; recentArtistIds: string[] }, signal: AbortSignal) =>
      request<{ tracks: Track[] }>(withStorefront(`/catalog/tracks/${encodeURIComponent(id)}/related`, country), {
        method: 'POST', body: JSON.stringify(input), signal,
      }),
    genreCatalog: (slug: string, offset = 0, signal?: AbortSignal) =>
      request<{
        genre: Genre; tracks: Track[]; hasMore: boolean; tracksAvailable?: boolean; albums: Album[]; albumsAvailable: boolean;
      }>(
        `/catalog/genres/${encodeURIComponent(slug)}/catalog?offset=${offset}`,
        { signal },
      ),
    artist: (id: string, sort: ArtistTrackSort = 'popular', country?: string) =>
      request<ArtistProfile>(withStorefront(`/catalog/artists/${encodeURIComponent(id)}?sort=${sort}`, country)),
    artistProfile: (id: string, country?: string) =>
      request<Pick<ArtistProfile, 'artist' | 'albums'> & { albumsAvailable?: boolean }>(
        withStorefront(`/catalog/artists/${encodeURIComponent(id)}/profile`, country),
      ),
    resolveArtist: (name: string, country?: string) =>
      request<Artist>(withStorefront(`/catalog/artists/resolve?name=${encodeURIComponent(name)}`, country)),
    artistTracks: (id: string, offset: number, sort: ArtistTrackSort = 'popular', country?: string, signal?: AbortSignal) =>
      request<{ tracks: Track[]; hasMore: boolean }>(
        withStorefront(`/catalog/artists/${encodeURIComponent(id)}/tracks?offset=${offset}&sort=${sort}`, country),
        { signal },
      ),
    album: (id: string, country?: string) =>
      request<{ album: Album; tracks: Track[] }>(withStorefront(`/catalog/albums/${encodeURIComponent(id)}`, country)),

    signup: (input: { email: string; password: string; displayName: string }) =>
      request<User>('/auth/signup', { method: 'POST', body: JSON.stringify(input) }),
    login: (input: { email: string; password: string }) =>
      request<User>('/auth/login', { method: 'POST', body: JSON.stringify(input) }),
    logout: () => request<null>('/auth/logout', { method: 'POST' }),
    session: () => request<User>('/auth/me'),
    /** Never throws — returns null for "not signed in" AND for "couldn't
     * even reach @music/api". This runs from TopBar on every single page,
     * so an API hiccup has to degrade to a logged-out header, not take
     * the whole site down with it.
     *
     * `cookieHeader` is only needed when calling this from Astro
     * frontmatter (server-side): that fetch has no browser cookie jar of
     * its own, so pass `Astro.request.headers.get('cookie')` through
     * explicitly. Client-side (React islands, browser fetch) can omit it —
     * `credentials: 'include'` above already handles it there. */
    me: async (cookieHeader?: string | null): Promise<User | null> => {
      try {
        return await request<User>('/auth/me', cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined);
      } catch {
        return null;
      }
    },

    updateAccount: (input: { displayName?: string; avatar?: string | null; currentPassword?: string; newPassword?: string }) =>
      request<User>('/me', { method: 'PATCH', body: JSON.stringify(input) }),

    /** Fire-and-forget: called from the player the moment a track actually
     * starts. Never throws — not signed in, or @music/api being briefly
     * unreachable, is never worth interrupting playback over; the only
     * cost is that this one play doesn't shape future recommendations and
     * won't show up in "Recently played". Accepts a full Track (not just
     * artistId/genre) so it can double as the "Recently played" source —
     * see apps/api's listening_events table. */
    recordListen: async (track: Track): Promise<void> => {
      const eventId = globalThis.crypto?.randomUUID?.();
      const send = () => request<null>('/me/listening-events', {
        method: 'POST',
        body: JSON.stringify({ ...snapshotTrack(track), eventId }),
      });
      try {
        await send();
      } catch (error) {
        if (eventId && error instanceof MusicApiError && (error.status === undefined || error.status >= 500)) {
          await send().catch(() => undefined);
        }
      }
    },

    /** Never throws — returns [] rather than surfacing "not signed in" or
     * an unreachable API as an error, matching me()'s philosophy: this
     * feeds packages/domain's cold-start fallback, so "no history" and
     * "couldn't check" both just mean "show the cold-start pick". */
    listeningHistory: async (cookieHeader?: string | null): Promise<ListeningEvent[]> => {
      try {
        return await request<ListeningEvent[]>(
          '/me/listening-events?limit=50',
          cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined,
        );
      } catch {
        return [];
      }
    },

    /** Never throws — an empty list reads the same as "you haven't played
     * anything yet" whether that's true or the API hiccuped. */
    recentlyPlayed: async (cookieHeader?: string | null): Promise<RecentlyPlayedTrack[]> => {
      try {
        return await request<RecentlyPlayedTrack[]>(
          '/me/recently-played?limit=30',
          cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined,
        );
      } catch {
        return [];
      }
    },

    recommendations: () => request<{ tracks: Track[]; seeds: string[] }>('/me/recommendations'),
    removeRecentlyPlayed: (id: string) =>
      request<null>(`/me/recently-played/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    mostPlayed: (offset = 0, limit = 20) =>
      request<{ tracks: MostPlayedTrack[]; hasMore: boolean }>(`/me/most-played?offset=${offset}&limit=${limit}`),
    favorites: (cookieHeader?: string | null) =>
      request<FavoriteTrack[]>('/me/favorites', cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined),
    /** Never throws — an unreachable API or logged-out state both just
     * mean "nothing shows as favorited yet", not an error worth surfacing
     * for what's a purely cosmetic heart-icon check. */
    checkFavorites: async (trackIds: string[]): Promise<string[]> => {
      if (trackIds.length === 0) return [];
      try {
        return await request<string[]>('/me/favorites/check', { method: 'POST', body: JSON.stringify({ trackIds }) });
      } catch {
        return [];
      }
    },
    addFavorite: (track: Track) =>
      request<null>('/me/favorites', {
        method: 'POST',
        body: JSON.stringify({
          trackId: track.id,
          title: track.title,
          artistId: track.artistId,
          artistName: track.artistName,
          albumTitle: track.albumTitle,
          coverUrl: track.coverUrl,
          previewUrl: track.previewUrl,
          durationMs: track.durationMs,
          genre: track.genre,
        }),
      }),
    removeFavorite: (trackId: string) => request<null>(`/me/favorites/${encodeURIComponent(trackId)}`, { method: 'DELETE' }),

    followedArtists: (cookieHeader?: string | null) =>
      request<FollowedArtist[]>('/me/following', cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined),
    checkFollowing: async (artistIds: string[]): Promise<string[]> => {
      if (artistIds.length === 0) return [];
      return request<string[]>('/me/following/check', {
        method: 'POST',
        body: JSON.stringify({ artistIds }),
      });
    },
    followArtist: (artist: { id: string; name: string; genre?: string; profileUrl?: string }) =>
      request<null>('/me/following', {
        method: 'POST',
        body: JSON.stringify({
          artistId: artist.id,
          name: artist.name,
          genre: artist.genre,
          profileUrl: artist.profileUrl,
        }),
      }),
    unfollowArtist: (artistId: string) =>
      request<null>(`/me/following/${encodeURIComponent(artistId)}`, { method: 'DELETE' }),

    playlists: (cookieHeader?: string | null) =>
      request<PlaylistSummary[]>('/me/playlists', cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined),
    playlistPage: (cursor?: string) => {
      const params = new URLSearchParams({ limit: '20' });
      if (cursor) params.set('cursor', cursor);
      return request<PlaylistPage>(`/me/playlists?${params}`);
    },
    createPlaylist: (name: string, track: Track) =>
      request<PlaylistSummary>('/me/playlists', { method: 'POST', body: JSON.stringify({ name, track: snapshotTrack(track) }) }),
    deletePlaylist: (playlistId: string) => request<null>(`/me/playlists/${encodeURIComponent(playlistId)}`, { method: 'DELETE' }),
    playlist: (playlistId: string, cookieHeader?: string | null) =>
      request<PlaylistDetail>(
        `/me/playlists/${encodeURIComponent(playlistId)}`,
        cookieHeader ? { headers: { Cookie: cookieHeader } } : undefined,
      ),
    addToPlaylist: (playlistId: string, track: Track) =>
      request<null>(`/me/playlists/${encodeURIComponent(playlistId)}/tracks`, {
        method: 'POST',
        body: JSON.stringify(snapshotTrack(track)),
      }),
    removeFromPlaylist: (playlistId: string, trackId: string) =>
      request<null>(`/me/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`, {
        method: 'DELETE',
      }),
  };
}

export type MusicApiClient = ReturnType<typeof createMusicApiClient>;
export type {
  Track,
  Album,
  Artist,
  SearchResults,
  ArtistProfile,
  User,
  ListeningEvent,
  RecentlyPlayedTrack,
  MostPlayedTrack,
  FavoriteTrack,
  FollowedArtist,
  PlaylistSummary,
  PlaylistDetail,
};
