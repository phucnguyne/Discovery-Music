import type { ChangeEvent } from 'react';
import type { PlayTrackDetail } from '../../lib/events';
import PlayerArtwork, { playerThumbnailSize } from './PlayerArtwork';
import styles from '../../styles/miniplayer.css?inline';

interface Props {
  track: PlayTrackDetail;
  isPlaying: boolean;
  progress: number;
  duration: number;
  hasPrevious: boolean;
  hasNext: boolean;
  closeLabel: string;
  onClose: () => void;
  onToggle: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeek: (event: ChangeEvent<HTMLInputElement>) => void;
}

export default function MiniPlayer({
  track, isPlaying, progress, duration, hasPrevious, hasNext, closeLabel,
  onClose, onToggle, onPrevious, onNext, onSeek,
}: Props) {
  return (
    <section className="mini-player" aria-label="Miniplayer">
      <style>{styles}</style>
      <div className="mini-player__row">
        <PlayerArtwork key={track.id} artwork={track.artwork} size={playerThumbnailSize} className="mini-player__cover" />
        <div className="mini-player__track">
          <strong>{track.title}</strong>
          <span>{track.artist}</span>
        </div>
        <button type="button" onClick={onClose} className="mini-player__close" title={closeLabel} aria-label={closeLabel}>
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="mini-player__bottom">
        <div className="mini-player__transport">
          <button type="button" onClick={onPrevious} disabled={!hasPrevious} aria-label="Previous track">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM19 5v14l-11-7z" /></svg>
          </button>
          <button type="button" onClick={onToggle} className="mini-player__play" aria-label={isPlaying ? 'Pause' : 'Play'}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
              <path d={isPlaying ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5.5v13l11-6.5z'} />
            </svg>
          </button>
          <button type="button" onClick={onNext} disabled={!hasNext} aria-label="Next track">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM5 5v14l11-7z" /></svg>
          </button>
        </div>
        <div className="mini-player__timeline">
          <span style={{ width: `${Math.min(100, progress / duration * 100)}%` }} aria-hidden="true" />
          <input aria-label="Seek in miniplayer" type="range" min={0} max={duration} step={0.1} value={progress} onChange={onSeek} />
        </div>
      </div>
    </section>
  );
}
