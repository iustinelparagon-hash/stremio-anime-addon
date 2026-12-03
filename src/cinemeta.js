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

async function getFribbList() {
  return animeListCache.getOrFetch(
    "fribb-raw-list",
    async () => {
      try {
        const res = await fetch(FRIBB_LIST_URL, {
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) return [];
        const list = await res.json();
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    },
    { shouldCache: (list) => list.length > 0 }
  );
}

export async function getKitsuToImdbMap() {
  return animeListCache.getOrFetch(
    "fribb-map",
    async () => {
      const map = new Map();
      const list = await getFribbList();
      for (const entry of list) {
        const imdbs = extractImdbIds(entry.imdb_id);
        if (entry.kitsu_id && imdbs.length > 0) {
          map.set(String(entry.kitsu_id), imdbs[0]);
        }
      }
      return map;
    },
    { shouldCache: (map) => map.size > 0 }
  );
}

// Long-running continuous anime with filler lists that also have later sequel cours on the same IMDb ID
const CONTINUOUS_ANIME_IMDB_OVERRIDES = new Set([
  "tt0434665", // Bleach (366 eps)
  "tt7441658", // Black Clover (170 eps)
  "tt1528406", // Fairy Tail (328 eps across 3 Kitsu parts)
  "tt0131179", // Detective Conan (1100+ eps)
  "tt0988818", // Gintama (367 eps across 6 Kitsu parts)
]);

export async function getImdbToKitsuMap() {
  return animeListCache.getOrFetch(
    "fribb-reverse-map",
    async () => {
      const reverse = new Map();
      const list = await getFribbList();
      const grouped = new Map();
      for (const entry of list) {
        if (!entry.kitsu_id) continue;
        const kitsuId = String(entry.kitsu_id);
        const isTv = String(entry.type || "").toUpperCase() === "TV";
        for (const imdbId of extractImdbIds(entry.imdb_id)) {
          const bucket = grouped.get(imdbId) || { tvCount: 0, best: null };
          if (isTv) bucket.tvCount += 1;
          const prev = bucket.best;
          if (
            !prev ||
            (isTv && !prev.isTv) ||
            (isTv === prev.isTv && Number(kitsuId) < Number(prev.kitsuId))
          ) {
            bucket.best = { kitsuId, isTv };
          }
          grouped.set(imdbId, bucket);
        }
      }
      // Only map to animeabs: when an IMDb ID represents a single continuous TV series
      // (or a known long-runner override). Multi-season split anime like AoT stay on Cinemeta tt...
      for (const [imdbId, bucket] of grouped.entries()) {
        if (bucket.best && (bucket.tvCount <= 1 || CONTINUOUS_ANIME_IMDB_OVERRIDES.has(imdbId))) {
          reverse.set(imdbId, bucket.best.kitsuId);
        }
      }
      return reverse;
    },
    { shouldCache: (map) => map.size > 0 }
  );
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

function detectSeasonNumber(title) {
  if (!title) return 1;
  const m = title.match(/\b(?:season|part|cour)\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
  return m ? Number(m[1] || m[2]) || 1 : 1;
}

/**
 * Fetch real HD per-episode thumbnails from TVmaze (zero 404s) + show logo/background from Cinemeta.
 * Returns { epThumbs: Map<number, string>, imdbId?: string, poster?: string, logo?: string, background?: string }.
 */
export async function getCinemetaEnrichment(kitsuId, title, year, epCount = 0) {
  return cinemetaCache.getOrFetch(`cmeta:${kitsuId}:${epCount}`, async () => {
    const epThumbs = new Map();
    const imdbId = await resolveImdbId(kitsuId, title, year);
    if (!imdbId) return { epThumbs };

    const [cmetaRes, tvmazeEps] = await Promise.all([
      fetch(`https://v3-cinemeta.strem.io/meta/series/${imdbId}.json`, {
        signal: AbortSignal.timeout(8000),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`https://api.tvmaze.com/lookup/shows?imdb=${imdbId}`, {
        signal: AbortSignal.timeout(6000),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((show) =>
          show?.id
            ? fetch(`https://api.tvmaze.com/shows/${show.id}/episodes`, {
                signal: AbortSignal.timeout(8000),
              }).then((r) => (r.ok ? r.json() : []))
            : []
        )
        .catch(() => []),
    ]);

    const regularEps = (tvmazeEps || []).filter((e) => e.number !== null && e.season > 0);
    let targetEps = regularEps;
    if (epCount > 0 && epCount < 100 && regularEps.length > Math.max(epCount * 1.35, epCount + 5)) {
      const seasonNum = detectSeasonNumber(title);
      const seasonEps = regularEps.filter((e) => e.season === seasonNum);
      if (seasonEps.length > 0) {
        targetEps = seasonEps;
      }
    }

    targetEps.forEach((e, idx) => {
      const img = e.image?.original || e.image?.medium;
      if (img) {
        epThumbs.set(idx + 1, img);
      }
    });

    const meta = cmetaRes?.meta;
    return {
      epThumbs,
      imdbId,
      poster: getImdbPosterUrl(imdbId),
      logo: meta?.logo || undefined,
      background: meta?.background || undefined,
    };
  });
}
