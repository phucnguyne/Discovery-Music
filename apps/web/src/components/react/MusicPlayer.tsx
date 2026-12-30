import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { OPEN_QUEUE_EVENT, PLAY_STATE_EVENT, TOGGLE_PLAY_EVENT, PLAY_QUEUE_ITEM_EVENT, listenForPlayTrack, type PlayTrackDetail } from '../../lib/events';
import { api } from '../../lib/api';
import { ignoresShortcut } from '../../lib/keyboard';
import { thumbSrc } from '../../lib/format';
import PlayerArtwork, { panelCoverSize, playerThumbnailSize } from './PlayerArtwork';
import ArtistNames from './ArtistNames';
import { finishQueueSearch, playableTrack, readInitialQueue, readQueue, replaceQueue, selectQueuedTrack, startQueueSearch, subscribeQueue, trackSnapshot } from '../../lib/play-queue';
import '../../styles/player.css';

type PictureInPictureWindow = Window & {
  documentPictureInPicture?: { requestWindow: (options: { width: number; height: number }) => Promise<Window> };
};
type RepeatMode = 'off' | 'track' | 'list';

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function MusicPlayer() {
  const [current, setCurrent] = useState<PlayTrackDetail | null>(null);
  const { tracks: queue, index: queueIndex, searching } = useSyncExternalStore(subscribeQueue, readQueue, readInitialQueue);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // seconds
  const [duration, setDuration] = useState(30); // preview clips are ~30s
  const [volume, setVolume] = useState(0.85);
  const [error, setError] = useState<string | null>(null);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [autoplayNext, setAutoplayNext] = useState(true);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playRequest = useRef(0);
  const playerRef = useRef<HTMLDivElement>(null);
  const waitingNext = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [mini, setMini] = useState(false);
  const [floatingWindow, setFloatingWindow] = useState<Window | null>(null);
  const floatingRef = useRef<Window | null>(null);
  const relatedRequest = useRef<AbortController | null>(null);
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = volume;
    audioRef.current = audio;

    const onTime = () => setProgress(audio.currentTime);
    const onLoaded = () => setDuration(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30);
    const onEnded = () => {
      const mode = repeatModeRef.current;
      const { index, tracks } = readQueue();
      if (mode === 'track') playAtIndex(index);
      else if (mode === 'list') playAtIndex((index + 1) % tracks.length);
      else if (autoplayNextRef.current && tracks[index + 1]) playAtIndex(index + 1);
      else {
        waitingNext.current = autoplayNextRef.current;
        setIsPlaying(false);
      }
    };
    const onError = () => setError('This track has no playable preview.');

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onLoaded);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.pause();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handler = () => togglePlay();
    window.addEventListener(TOGGLE_PLAY_EVENT, handler);
    return () => window.removeEventListener(TOGGLE_PLAY_EVENT, handler);
  });

  const repeatModeRef = useRef<RepeatMode>('off');
  const autoplayNextRef = useRef(true);
  useEffect(() => { repeatModeRef.current = repeatMode; }, [repeatMode]);
  useEffect(() => { autoplayNextRef.current = autoplayNext; }, [autoplayNext]);

  const loadTrack = useCallback((track: PlayTrackDetail) => {
    waitingNext.current = false;
    setError(null);
    setCurrent(track);
    setIsPlaying(false);
    setProgress(0);
    const audio = audioRef.current;
    if (!audio) return;
    const request = ++playRequest.current;
    setDuration(30);
    audio.src = track.previewUrl;
    audio.play().then(() => {
      if (request !== playRequest.current) return;
      setIsPlaying(true);
      void api.recordListen(trackSnapshot(track));
    }).catch(() => {
      if (request === playRequest.current) setError('Playback was blocked. Tap play again.');
    });
  }, []);

  const playAtIndex = useCallback((index: number) => {
    const track = selectQueuedTrack(index);
    if (track) loadTrack(track);
  }, [loadTrack]);

  useEffect(() => {
    const stop = listenForPlayTrack((detail) => {
      if (!detail.previewUrl) return;
      relatedRequest.current?.abort();
      attempted.current.clear();
      replaceQueue(detail);
      loadTrack(detail);
    });
    const playQueued = (event: Event) => playAtIndex((event as CustomEvent<number>).detail);
    window.addEventListener(PLAY_QUEUE_ITEM_EVENT, playQueued);
    return () => {
      stop();
      relatedRequest.current?.abort();
      window.removeEventListener(PLAY_QUEUE_ITEM_EVENT, playQueued);
    };
  }, [loadTrack, playAtIndex]);

  useEffect(() => {
    if (!current || !autoplayNext || queue.length - queueIndex > 5 || searching || attempted.current.has(current.id)) return;
    attempted.current.add(current.id);
    const controller = new AbortController();
    relatedRequest.current = controller;
    const revision = startQueueSearch();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(9_000)]);
    void api.relatedTracks(current.id, current.country, signal).then(({ tracks }) => {
      finishQueueSearch(revision, tracks.map((track) => playableTrack(track, current.country)));
    }).catch(() => finishQueueSearch(revision, []));
  }, [current, autoplayNext, queue, queueIndex, searching]);

  useEffect(() => {
    if (waitingNext.current && autoplayNext && repeatMode === 'off' && queue[queueIndex + 1]) {
      playAtIndex(queueIndex + 1);
    }
  }, [queue, queueIndex, autoplayNext, repeatMode, playAtIndex]);

  const upcomingCover = queue[queueIndex + 1]?.artwork;
  useEffect(() => {
    if (!upcomingCover) return;
    const sizes = matchMedia('(min-width: 1181px)').matches ? [playerThumbnailSize, panelCoverSize] : [playerThumbnailSize];
    for (const size of sizes) {
      const image = new Image();
      image.fetchPriority = 'low';
      image.src = thumbSrc(upcomingCover, size);
    }
  }, [upcomingCover]);

  useEffect(() => {
    const exitBrowserFullscreen = () => { if (!document.fullscreenElement) setExpanded(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setExpanded(false); };
    document.addEventListener('fullscreenchange', exitBrowserFullscreen);
    window.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', exitBrowserFullscreen);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  useEffect(() => () => floatingRef.current?.close(), []);

  async function toggleMini() {
    if (floatingRef.current) {
      floatingRef.current.close();
      return;
    }
    if (mini) {
      setMini(false);
      return;
    }
    const pip = (window as PictureInPictureWindow).documentPictureInPicture;
    if (pip) {
      try {
        const floating = await pip.requestWindow({ width: 350, height: 192 });
        floatingRef.current = floating;
        floating.document.title = 'Discovery Music player';
        floating.addEventListener('pagehide', () => {
          floatingRef.current = null;
          setFloatingWindow(null);
        }, { once: true });
        setFloatingWindow(floating);
        return;
      } catch {
        // Keep the compact player available when the browser declines a separate window.
      }
    }
    setMini(true);
  }

  async function toggleFullscreen() {
    if (expanded) {
      if (document.fullscreenElement === playerRef.current) await document.exitFullscreen().catch(() => undefined);
      setExpanded(false);
      return;
    }
    setExpanded(true);
    setMini(false);
    await playerRef.current?.requestFullscreen?.().catch(() => undefined);
  }

  // Broadcast our true play state so vinyls can spin/pause in sync.
  useEffect(() => {
    if (current) {
      window.dispatchEvent(
        new CustomEvent(PLAY_STATE_EVENT, {
          detail: { id: current.id, isPlaying },
        })
      );
    }
  }, [current, isPlaying]);

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio || !current) return;
    waitingNext.current = false;
    if (isPlaying) {
      audio.pause();
      setProgress(audio.currentTime);
      setIsPlaying(false);
    } else {
      if (audio.ended || (audio.duration > 0 && audio.currentTime >= audio.duration)) {
        audio.currentTime = 0;
      }
      const request = playRequest.current;
      setError(null);
      audio.play().then(() => {
        if (request === playRequest.current) setIsPlaying(true);
      }).catch(() => {
        if (request === playRequest.current) setError('Playback was blocked. Tap play again.');
      });
    }
  }

  useEffect(() => {
    if (!current) return;
    const audio = audioRef.current;
    if (!audio) return;

    function handlePlaybackShortcut(event: KeyboardEvent) {
      if (ignoresShortcut(event)) return;
      if (event.key === ' ') {
        if (event.target instanceof Element && event.target.closest('a, button, summary, [role="button"]')) return;
        event.preventDefault();
        if (!event.repeat) togglePlay();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = event.key === 'ArrowLeft' ? -1 : 1;
        if (event.shiftKey) {
          if (!event.repeat) playAtIndex(readQueue().index + step);
        } else if (audio && Number.isFinite(audio.duration)) {
          const time = Math.min(audio.duration, Math.max(0, audio.currentTime + step * 5));
          audio.currentTime = time;
          setProgress(time);
        }
      }
    }

    window.addEventListener('keydown', handlePlaybackShortcut);
    return () => window.removeEventListener('keydown', handlePlaybackShortcut);
  });

  function seek(e: React.ChangeEvent<HTMLInputElement>) {
    const audio = audioRef.current;
    if (!audio) return;
    const t = Number(e.target.value);
    audio.currentTime = t;
    setProgress(t);
  }

  function changeVolume(e: React.ChangeEvent<HTMLInputElement>) {
    const v = Number(e.target.value);
    setVolume(v);
    if (audioRef.current) audioRef.current.volume = v;
  }

  function cycleRepeatMode() {
    setRepeatMode((mode) => mode === 'off' ? 'track' : mode === 'track' ? 'list' : 'off');
  }

  if (!current) {
    return (
      <div className="player player--idle" role="status">
        <p>Pick a track to start listening — previews are 30 seconds, courtesy of Apple/iTunes.</p>
      </div>
    );
  }

  return (
    <div ref={playerRef} className={`player${expanded ? ' player--expanded' : ''}${mini ? ' player--mini' : ''}`}>
      <div className="player__track">
        <PlayerArtwork key={current.id} artwork={current.artwork} size={expanded ? 600 : playerThumbnailSize} className="player__art" />
        <div className="player__meta">
          <p className="player__title">{current.title}</p>
          <ArtistNames className="player__artist" name={current.artist} artistId={current.artistId} />
        </div>
      </div>

      <div className="player__center">
        <div className="player__transport">
          <button type="button" aria-label="Previous track" onClick={() => playAtIndex(queueIndex - 1)} disabled={queueIndex === 0}>
            <svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 5h2v14H6zM19 5v14l-11-7 11-7z" fill="currentColor" /></svg>
          </button>
          <button type="button" className="player__play" aria-label={isPlaying ? 'Pause' : 'Play'} onClick={togglePlay}>
            {isPlaying ? (
              <svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor" /></svg>
            )}
          </button>
          <button type="button" aria-label="Next track" onClick={() => playAtIndex(queueIndex + 1)} disabled={queueIndex >= queue.length - 1}>
            <svg viewBox="0 0 24 24" width="18" height="18"><path d="M16 5h2v14h-2zM5 5v14l11-7L5 5z" fill="currentColor" /></svg>
          </button>
        </div>

        <div className="player__scrub">
          <span className="player__time">{formatTime(progress)}</span>
          <div className="player__timeline">
            <div className="player__elapsed" style={{ width: `${Math.min(100, progress / duration * 100)}%` }} aria-hidden="true" />
            <input
              className="player__range"
              type="range"
              min={0}
              max={duration || 30}
              step={0.1}
              value={progress}
              onChange={seek}
              aria-label="Seek"
              aria-valuetext={`${formatTime(progress)} of ${formatTime(duration)}`}
            />
          </div>
          <span className="player__time">{formatTime(duration)}</span>
        </div>
        {error && <p className="player__error">{error}</p>}
      </div>

      <div className="player__volume">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path d="M4 9v6h4l5 5V4L8 9H4z" fill="currentColor" />
        </svg>
        <input type="range" min={0} max={1} step={0.01} value={volume} onChange={changeVolume} aria-label="Volume" />
      </div>

      <div className="player__options" aria-label="Playback options">
        <button
          type="button"
          className="player__option"
          aria-label={`Repeat ${repeatMode === 'off' ? 'off' : repeatMode === 'track' ? 'one track' : 'list'}`}
          aria-pressed={repeatMode !== 'off'}
          title={`Repeat: ${repeatMode}`}
          onClick={cycleRepeatMode}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {repeatMode === 'track' && <span className="player__repeat-one">1</span>}
        </button>
        <button
          type="button"
          className="player__option"
          aria-label={`Autoplay next ${autoplayNext ? 'on' : 'off'}`}
          aria-pressed={autoplayNext}
          title={`Autoplay next: ${autoplayNext ? 'on' : 'off'}`}
          onClick={() => { waitingNext.current = false; setAutoplayNext((enabled) => !enabled); }}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M4 5h10M4 9h10M4 13h6M17 12l5 4-5 4v-8z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          type="button"
          className="player__option player__queue-button"
          aria-label="Open queue"
          title="Queue"
          onClick={() => window.dispatchEvent(new CustomEvent(OPEN_QUEUE_EVENT))}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M4 6h16M4 12h10M4 18h10m4-8 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Queue</span>
        </button>
        <button className="player__option player__fullscreen" type="button" aria-label={expanded ? 'Exit fullscreen' : 'Enter fullscreen'}
          title={expanded ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={() => void toggleFullscreen()}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d={expanded ? 'M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6' : 'M3 9V3h6m6 0h6v6M3 15v6h6m12-6v6h-6'} strokeLinecap="round" />
          </svg>
        </button>
        {!expanded && <button type="button" className="player__option player__mini" aria-label={mini || floatingWindow ? 'Restore player' : 'Open miniplayer'}
          title={mini || floatingWindow ? 'Restore player' : 'Open miniplayer'} aria-pressed={mini || Boolean(floatingWindow)} onClick={() => void toggleMini()}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" /><rect x="12" y="11" width="6" height="5" rx="1" />
          </svg>
        </button>}
      </div>
      {floatingWindow && createPortal(
        <div className="mini-window">
          <style>{`
            body { margin: 0; background: #f5f4f7; }
            .mini-window { box-sizing: border-box; display: grid; gap: 12px; padding: 14px; color: #17151d; font: 15px system-ui, sans-serif; }
            .mini-window strong, .mini-window small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
            .mini-window small { color: #57535f; }
            .mini-window nav { display: flex; gap: 8px; align-items: center; }
            .mini-window button { padding: 6px 8px; border-radius: 9px; border: 1px solid #d5d3db; background: white; color: #17151d; cursor: pointer; }
            .mini-window input { width: 100%; accent-color: #08766f; }
          `}</style>
          <strong>{current.title}</strong>
          <small>{current.artist}</small>
          <nav aria-label="Miniplayer controls">
            <button type="button" disabled={queueIndex === 0} onClick={() => playAtIndex(queueIndex - 1)}>Previous</button>
            <button type="button" onClick={togglePlay}>{isPlaying ? 'Pause' : 'Play'}</button>
            <button type="button" disabled={queueIndex >= queue.length - 1} onClick={() => playAtIndex(queueIndex + 1)}>Next</button>
            <button type="button" onClick={() => floatingWindow.close()}>Close</button>
          </nav>
          <input aria-label="Seek in miniplayer" type="range" min={0} max={duration} step={0.1} value={progress} onChange={seek} />
        </div>,
        floatingWindow.document.body,
      )}
    </div>
  );
}
