const DEFAULT_RPDB_KEY = "t0-free-rpdb-blocks";

/**
 * Build an RPDB poster URL with ratings (falling back to Metahub if no RPDB key).
 */
export function getImdbPosterUrl(imdbId) {
  if (!imdbId) return undefined;
  const rpdbKey = (process.env.RPDB_KEY || DEFAULT_RPDB_KEY).trim();
  if (rpdbKey) {
    return `https://api.ratingposterdb.com/${encodeURIComponent(rpdbKey)}/imdb/poster-default/${imdbId}.jpg?fallback=true`;
  }
  return `https://images.metahub.space/poster/medium/${imdbId}/img`;
}

export function getImdbBackgroundUrl(imdbId) {
  return imdbId ? `https://images.metahub.space/background/medium/${imdbId}/img` : undefined;
}

export function getImdbLogoUrl(imdbId) {
  return imdbId ? `https://images.metahub.space/logo/medium/${imdbId}/img` : undefined;
}
