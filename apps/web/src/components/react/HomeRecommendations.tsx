import { useEffect, useState } from 'react';
import { pickRecommendationSeed } from '@music/domain';
import { GENRES, type Genre, type Track } from '@music/types';
import { api } from '../../lib/api';
import SearchTracks from './SearchTracks';

export default function HomeRecommendations() {
  const [recommendations, setRecommendations] = useState<{ genre: Genre; tracks: Track[] } | null>();

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const history = await api.listeningHistory();
        if (!active) return;
        const genre = pickRecommendationSeed(history, GENRES);
        const { tracks } = await api.genreTracks(genre.slug, 0);
        if (active) setRecommendations({ genre, tracks: tracks.slice(0, 8) });
      } catch {
        if (active) setRecommendations(null);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  const heading = 'Recommended for you';
  if (recommendations?.tracks.length) {
    const { genre, tracks } = recommendations;
    return (
      <SearchTracks
        genreSlug={genre.slug}
        heading={heading}
        eyebrow={`Because you might like ${genre.label}`}
        seeAllHref={`/genre/${genre.slug}`}
        initialTracks={tracks}
        hasMore={false}
      />
    );
  }

  return (
    <section className="section" aria-busy={recommendations === undefined}>
      <div className="section-head"><h2>{heading}</h2></div>
      <p className="empty-state" role="status">
        {recommendations === undefined ? 'Loading recommendations…' : 'No recommendations to show right now.'}
      </p>
    </section>
  );
}
