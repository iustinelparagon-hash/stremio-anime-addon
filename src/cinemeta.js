import { TtlCache } from "./cache.js";
import { getImdbPosterUrl } from "./posters.js";

const animeListCache = new TtlCache(24 * 60 * 60 * 1000); // 24 hours
const cinemetaCache = new TtlCache(6 * 60 * 60 * 1000); // 6 hours

const FRIBB_LIST_URL =
  "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-mini.json";

function extractImdbIds(val) {
  const arr = Array.isArray(val) ? val : [val];
  return arr.filter((x) => typeof x === "string" && x.startsWith("tt"));
}

export async function getKitsuToImdbMap() {
  return animeListCache.getOrFetch("fribb-map", async () => {
    const map = new Map();
    try {
      const res = await fetch(FRIBB_LIST_URL, {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return map;
      const list = await res.json();
      for (const entry of list) {
        const imdbs = extractImdbIds(entry.imdb_id);
        if (entry.kitsu_id && imdbs.length > 0) {
          map.set(String(entry.kitsu_id), imdbs[0]);
        }
      }
    } catch {
      // Ignore network errors and fall back to Cinemeta search
    }
    return map;
  });
}

export async function getImdbToKitsuMap() {
  return animeListCache.getOrFetch("fribb-reverse-map", async () => {
    const reverse = new Map();
    try {
      const res = await fetch(FRIBB_LIST_URL, {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return reverse;
      const list = await res.json();
      for (const entry of list) {
        if (!entry.kitsu_id) continue;
        const kitsuId = String(entry.kitsu_id);
        const isTv = String(entry.type || "").toUpperCase() === "TV";
        for (const imdbId of extractImdbIds(entry.imdb_id)) {
          const prev = reverse.get(imdbId);
          if (
            !prev ||
            (isTv && !prev.isTv) ||
            (isTv === prev.isTv && Number(kitsuId) < Number(prev.kitsuId))
          ) {
            reverse.set(imdbId, { kitsuId, isTv });
          }
        }
      }
      for (const [imdbId, val] of reverse.entries()) {
        reverse.set(imdbId, val.kitsuId);
      }
    } catch {
      // Ignore
    }
    return reverse;
  });
}

async function resolveImdbId(kitsuId, title, year) {
  const map = await getKitsuToImdbMap();
  const mapped = map.get(String(kitsuId));
  if (mapped) return mapped;

  if (!title) return null;
  try {
    const res = await fetch(
      `https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(title)}.json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const metas = data.metas || [];
    if (year) {
      const yearMatch = metas.find((m) => String(m.releaseInfo || "").startsWith(String(year)));
      if (yearMatch) return yearMatch.id;
    }
    return metas[0]?.id || null;
  } catch {
    return null;
  }
}

/**
 * Fetch HD per-episode thumbnails and show logo/background from Cinemeta.
 * Returns { epThumbs: Map<number, string>, logo?: string, background?: string }.
 */
export async function getCinemetaEnrichment(kitsuId, title, year) {
  return cinemetaCache.getOrFetch(`cmeta:${kitsuId}`, async () => {
    const epThumbs = new Map();
    const imdbId = await resolveImdbId(kitsuId, title, year);
    if (!imdbId) return { epThumbs };

    try {
      const res = await fetch(`https://v3-cinemeta.strem.io/meta/series/${imdbId}.json`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { epThumbs };
      const data = await res.json();
      const meta = data.meta;
      if (!meta) return { epThumbs };

      const regularVideos = (meta.videos || [])
        .filter((v) => Number(v.season) > 0 && Number(v.episode) > 0)
        .sort((a, b) => a.season - b.season || a.episode - b.episode);

      regularVideos.forEach((v, idx) => {
        if (v.thumbnail) {
          epThumbs.set(idx + 1, v.thumbnail);
        }
      });

      return {
        epThumbs,
        imdbId,
        poster: getImdbPosterUrl(imdbId),
        logo: meta.logo || undefined,
        background: meta.background || undefined,
      };
    } catch {
      return { epThumbs };
    }
  });
}
