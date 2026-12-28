import { useEffect, useState } from 'react';
import type { ArtistTrackSort, GenrePeriod, GenreTrack, Track } from '@music/types';
import { api } from '../../lib/api';
import SearchTracks from './SearchTracks';

type Source =
  | { kind: 'genre'; slug: string; period: GenrePeriod; tracks: Track[]; hasMore: boolean; tracksAvailable?: boolean }
  | { kind: 'artist'; id: string; sort: ArtistTrackSort; country?: string };

type TrackPage = { tracks: (Track & Partial<Pick<GenreTrack, 'playCount'>>)[]; hasMore: boolean };
type LoadState = { status: 'loading' | 'error' } | { status: 'ready'; page: TrackPage };
const SECTION_TIMEOUT_MS = 6_000;

export default function DeferredCatalogTracks({ source }: { source: Source }) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SECTION_TIMEOUT_MS)]);
    const request = source.kind === 'genre'
      ? api.genreTracks(source.slug, 0, source.period, signal).then((page) => {
          if (!page.rankingAvailable) throw new Error('Listening rankings unavailable');
          return page;
        })
      : api.artistTracks(source.id, 0, source.sort, source.country, signal);

    request.then((page) => {
      if (!controller.signal.aborted) setLoad({ status: 'ready', page });
    }).catch(() => {
      if (!controller.signal.aborted) setLoad({ status: 'error' });
    });
    return () => controller.abort();
  }, [source, attempt]);

  const isGenre = source.kind === 'genre';
  const waitingForCatalog = isGenre && source.tracksAvailable === false;
  const page = load.status === 'ready' ? load.page : isGenre ? source : null;
  const ranked = isGenre && load.status === 'ready';
  const hasPlays = ranked && Boolean(load.page.tracks.some(({ playCount }) => playCount));
  const heading = isGenre
    ? hasPlays ? 'Most played tracks' : 'Songs'
    : source.sort === 'popular' ? 'Top songs on Apple Music' : 'Tracks';

  const pagination = isGenre
    ? { genreSlug: source.slug, genrePeriod: source.period, genreCatalogOnly: !ranked }
    : { artistId: source.id, artistSort: source.sort, artistCountry: source.country };

  return (
    <div data-deferred-tracks>
      {load.status === 'loading' && (
        <p className="empty-state" role="status">{isGenre && !waitingForCatalog ? 'Loading listening rankings…' : 'Loading tracks…'}</p>
      )}
      {load.status === 'error' && (
        <div className="empty-state">
          <p role="alert">{isGenre && !waitingForCatalog ? 'Listening rankings are temporarily unavailable.' : 'These tracks are temporarily unavailable.'}</p>
          <button type="button" className="pill" onClick={() => {
            setLoad({ status: 'loading' });
            setAttempt((value) => value + 1);
          }}>Try again</button>
        </div>
      )}
      {ranked && <p className="empty-state">{hasPlays ? 'Ranked by plays on Discovery Music.' : 'No Discovery Music plays recorded for this period yet.'}</p>}
      {page && page.tracks.length > 0 ? (
        <SearchTracks
          key={load.status === 'ready' ? 'loaded' : 'catalog'}
          {...pagination}
          heading={heading}
          initialTracks={page.tracks}
          hasMore={page.hasMore}
          hideLoadMore={load.status === 'loading'}
          syncFavoritesOnRender={load.status === 'ready'}
        />
      ) : (
        <section className="section">
          <h2>{heading}</h2>
          {(load.status === 'ready' || (isGenre && !waitingForCatalog)) && <p className="empty-state">No tracks found.</p>}
        </section>
      )}
    </div>
  );
}
