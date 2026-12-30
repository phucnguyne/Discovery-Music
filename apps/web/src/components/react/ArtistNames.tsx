import { withCatalogReturn } from '../../lib/catalog-navigation';
import { getDisplayArtists } from '../../lib/artist-display';

interface Props {
  name: string;
  artistId?: string;
  country?: string;
  className?: string;
  returnTo?: string;
}

export default function ArtistNames({ name, artistId, country, className, returnTo }: Props) {
  const artists = getDisplayArtists(name, artistId, country);

  return (
    <span className={className}>
      {artists.map((artist, index) => (
        <span key={`${artist.name}-${index}`}>
          {index > 0 && ', '}
          <a href={returnTo ? withCatalogReturn(artist.href, returnTo) : artist.href}>{artist.name}</a>
        </span>
      ))}
    </span>
  );
}
