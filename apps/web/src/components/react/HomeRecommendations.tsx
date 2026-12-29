import { useEffect, useState } from 'react';
import type { Track } from '@music/types';
import { api } from '../../lib/api';
import SearchTracks from './SearchTracks';

export default function HomeRecommendations() {
  const [recommendations, setRecommendations] = useState<{ seeds: string[]; tracks: Track[] }>();
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void api.me().then(async (user) => {
      if (!active || !user) return;
      setAvailable(true);
      try {
        const result = await api.recommendations();
        if (active) setRecommendations(result);
      } catch {
        if (active) setError(true);
      }
    });
    return () => { active = false; };
  }, []);

  if (!available) return null;
  const heading = 'Recommended for you';
  if (recommendations?.tracks.length) {
    return <SearchTracks heading={heading} eyebrow={`Based on your plays of ${recommendations.seeds.join(' and ')}`}
      initialTracks={recommendations.tracks} hasMore={false} syncFavoritesOnRender />;
  }

  return <section className="section">
    <h2>{heading}</h2>
    <p className="empty-state" role="status">
      {error ? 'Recommendations are temporarily unavailable.'
        : recommendations ? 'Play more music to discover similar songs here.' : 'Loading recommendations…'}
    </p>
  </section>;
}
