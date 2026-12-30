import { useState } from 'react';
import { thumbSrc } from '../../lib/format';

export const playerThumbnailSize = 128;
export const panelCoverSize = 420;

export default function PlayerArtwork({ artwork, size, className }: { artwork: string; size: number; className: string }) {
  const source = thumbSrc(artwork, size);
  return <Cover key={source} src={source} className={className} />;
}

function Cover({ src, className }: { src: string; className: string }) {
  const [loaded, setLoaded] = useState(false);
  return <span className={`player-artwork ${className}`} aria-hidden="true">
    <span className="player-artwork__placeholder">♫</span>
    {src && <img src={src} alt="" data-loaded={loaded} decoding="async" onLoad={() => setLoaded(true)}
      onError={() => setLoaded(false)} />}
  </span>;
}
