import { TtlCache } from "./cache.js";
import { getImdbPosterUrl } from "./posters.js";

const TRAKT_BASE = "https://api.trakt.tv";
const recoCache = new TtlCache(5 * 60 * 1000); // Fast 5-minute refresh

function getTraktConfig() {
  return {
    clientId: (process.env.TRAKT_CLIENT_ID || "").trim(),
    username: (process.env.TRAKT_USERNAME || "").trim().replace(/^@/, ""),
    accessToken: (process.env.TRAKT_ACCESS_TOKEN || "").trim(),
  };
}

async function traktGet(path, cfg) {
  const headers = {
    "Content-Type": "application/json",
    "trakt-api-version": "2",
    "trakt-api-key": cfg.clientId,
    "User-Agent": "StremioPersonalReco/1.0",
  };
  if (cfg.accessToken) {
    headers.Authorization = `Bearer ${cfg.accessToken}`;
  }

  const res = await fetch(`${TRAKT_BASE}${path}`, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Trakt API ${res.status} for ${path}`);
  }
  return res.json();
}

/**
 * Compute recency weight (exponential decay with ~30-day half-life).
 */
function recencyWeight(isoDate) {
  if (!isoDate) return 0.3;
  const ageDays = Math.max(0, (Date.now() - Date.parse(isoDate)) / (1000 * 60 * 60 * 24));
  return Math.exp(-ageDays / 45);
}

/**
 * Build a normalized genre affinity map from watched + rated items.
 */
function buildGenreAffinity(watchedItems, ratingMap) {
  const counts = new Map();
  for (const entry of watchedItems) {
    const item = entry.movie || entry.show;
    if (!item?.genres?.length) continue;
    const traktId = item.ids?.trakt;
    const rating = ratingMap.get(traktId);
    if (rating !== undefined && rating <= 4) continue;

    const ratingBoost = rating ? rating / 5 : 1;
    const weight = recencyWeight(entry.last_watched_at) * ratingBoost;
    for (const g of item.genres) {
      counts.set(g, (counts.get(g) || 0) + weight);
    }
  }

  const max = Math.max(1, ...counts.values());
  const normalized = new Map();
  for (const [g, val] of counts.entries()) {
    normalized.set(g, val / max);
  }
  return normalized;
}

/**
 * Select top weighted seed items from watched, ratings, and favorites.
 */
function pickSeeds(watchedItems, ratingItems, favoriteItems, ratingMap, kind, limit = 8) {
  const byTraktId = new Map();

  for (const entry of watchedItems) {
    const item = entry[kind];
    const traktId = item?.ids?.trakt;
    if (!traktId) continue;

    const rating = ratingMap.get(traktId);
    if (rating !== undefined && rating <= 5) continue;

    const recency = recencyWeight(entry.last_watched_at);
    const playBoost = Math.min(2.0, 1 + Math.log10(Math.max(1, entry.plays || 1)));
    const ratingBoost = rating ? 0.5 + rating / 5 : 1.0;

    byTraktId.set(traktId, {
      item,
      score: recency * playBoost * ratingBoost,
    });
  }

  for (const entry of favoriteItems) {
    const item = entry[kind];
    const traktId = item?.ids?.trakt;
    if (!traktId) continue;
    const prev = byTraktId.get(traktId);
    const score = Math.max(prev?.score || 0, 2.2 * recencyWeight(entry.listed_at));
    byTraktId.set(traktId, { item, score });
  }

  for (const entry of ratingItems) {
    const item = entry[kind];
    const traktId = item?.ids?.trakt;
    if (!traktId || (entry.rating || 0) <= 5) continue;
    if (!byTraktId.has(traktId)) {
      const score = (entry.rating / 5) * recencyWeight(entry.rated_at);
      byTraktId.set(traktId, { item, score });
    }
  }

  return [...byTraktId.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

function toStremioPreview(item, type, reason) {
  const imdbId = item.ids?.imdb;
  if (!imdbId) return null;
  return {
    id: imdbId,
    type,
    name: item.title,
    poster: getImdbPosterUrl(imdbId),
    posterShape: "poster",
    releaseInfo: item.year ? String(item.year) : undefined,
    genres: item.genres || [],
    description: item.overview
      ? reason
        ? `${item.overview}\n\n${reason}`
        : item.overview
      : reason || "",
  };
}

/**
 * Generate Netflix-style personalized recommendations for 'movie' or 'series'.
 */
export async function getPersonalizedCatalog({ type, mode = "top_picks", skip = 0 }) {
  const cfg = getTraktConfig();
  if (!cfg.clientId || !cfg.username) {
    return [];
  }

  const kind = type === "movie" ? "movie" : "show";
  const plural = type === "movie" ? "movies" : "shows";
  const cacheKey = `trakt:${cfg.username}:${type}:${mode}`;

  const allRanked = await recoCache.getOrFetch(cacheKey, async () => {
    const candidatesToTry = [cfg.username];
    const hyphenSlug = cfg.username.replace(/_/g, "-");
    if (hyphenSlug !== cfg.username) candidatesToTry.push(hyphenSlug);

    let watched = [];
    let ratings = [];
    let favorites = [];

    for (const slug of candidatesToTry) {
      const userPath = encodeURIComponent(slug);
      const [w, r, f] = await Promise.all([
        traktGet(`/users/${userPath}/watched/${plural}?extended=full`, cfg).catch(() => []),
        traktGet(`/users/${userPath}/ratings/${plural}?extended=full`, cfg).catch(() => []),
        traktGet(`/users/${userPath}/favorites/${plural}?extended=full`, cfg).catch(() => []),
      ]);
      if (w.length > 0 || r.length > 0 || f.length > 0) {
        watched = w;
        ratings = r;
        favorites = f;
        break;
      }
    }

    const watchedIds = new Set();
    for (const w of watched) {
      const id = w[kind]?.ids?.trakt;
      if (id) watchedIds.add(id);
    }

    const ratingMap = new Map();
    for (const r of ratings) {
      const id = r[kind]?.ids?.trakt;
      if (id && r.rating) {
        ratingMap.set(id, r.rating);
        watchedIds.add(id);
      }
    }
    for (const f of favorites) {
      const id = f[kind]?.ids?.trakt;
      if (id) watchedIds.add(id);
    }

    const combinedForGenre = [...watched, ...favorites, ...ratings];
    const genreAffinity = buildGenreAffinity(combinedForGenre, ratingMap);
    const seeds = pickSeeds(
      watched,
      ratings,
      favorites,
      ratingMap,
      kind,
      mode === "because_you_watched" ? 3 : 8
    );
    if (seeds.length === 0 && mode !== "trending_for_you") return [];

    // Fetch related items for each seed (plus trending for 'trending_for_you' mode) in parallel
    const [relatedLists, trendingItems] = await Promise.all([
      Promise.all(
        seeds.map((s) =>
          traktGet(`/${plural}/${s.item.ids.trakt}/related?extended=full&limit=20`, cfg)
            .then((items) => ({ seed: s, items }))
            .catch(() => ({ seed: s, items: [] }))
        )
      ),
      mode === "trending_for_you"
        ? traktGet(`/${plural}/trending?extended=full&limit=40`, cfg).catch(() => [])
        : Promise.resolve([]),
    ]);

    if (mode === "trending_for_you") {
      const rankedTrending = [];
      for (const entry of trendingItems) {
        const cand = entry[kind];
        const id = cand?.ids?.trakt;
        if (!id || !cand.ids?.imdb || watchedIds.has(id)) continue;

        const genres = cand.genres || [];
        let genreScore = 0;
        for (const g of genres) genreScore += genreAffinity.get(g) || 0;
        if (genres.length > 0) genreScore /= genres.length;

        const qualityBoost = cand.rating ? 0.7 + cand.rating / 20 : 1.0;
        const watchersBoost = 1 + Math.log10(Math.max(1, entry.watchers || 1)) * 0.25;
        const finalScore = (0.4 + genreScore) * qualityBoost * watchersBoost;

        const preview = toStremioPreview(
          cand,
          type,
          `Trending now (${entry.watchers || 0} watching) — matches your taste`
        );
        if (preview) rankedTrending.push({ preview, finalScore });
      }
      rankedTrending.sort((a, b) => b.finalScore - a.finalScore);
      return rankedTrending.map((r) => r.preview);
    }

    const candidates = new Map();
    for (const { seed, items } of relatedLists) {
      items.forEach((cand, idx) => {
        const id = cand.ids?.trakt;
        if (!id || !cand.ids?.imdb || watchedIds.has(id)) return;

        // Rank bonus from Trakt's similarity order + seed strength
        const rankScore = (1 - idx / 25) * seed.score;
        const existing = candidates.get(id) || {
          item: cand,
          score: 0,
          matchedSeeds: [],
        };
        existing.score += rankScore;
        existing.matchedSeeds.push(seed.item.title);
        candidates.set(id, existing);
      });
    }

    // Apply genre affinity + multi-seed consensus + Trakt rating quality boost
    const ranked = [];
    for (const entry of candidates.values()) {
      const genres = entry.item.genres || [];
      let genreScore = 0;
      for (const g of genres) {
        genreScore += genreAffinity.get(g) || 0;
      }
      if (genres.length > 0) genreScore /= genres.length;

      const consensusBoost = 1 + (entry.matchedSeeds.length - 1) * 0.45;
      const qualityBoost = entry.item.rating ? 0.7 + entry.item.rating / 20 : 1.0;

      let modeMultiplier = 1.0;
      if (mode === "hidden_gems") {
        // Favor high-rated titles with fewer total votes (less mainstream)
        const votes = entry.item.votes || 1000;
        if ((entry.item.rating || 0) < 7.2) modeMultiplier *= 0.4;
        modeMultiplier *= 1 / (1 + Math.log10(Math.max(100, votes)) * 0.35);
      }

      const finalScore =
        entry.score * consensusBoost * (1 + genreScore * 0.6) * qualityBoost * modeMultiplier;

      const uniqueSeeds = [...new Set(entry.matchedSeeds)].slice(0, 2);
      const reason =
        mode === "hidden_gems"
          ? `Hidden Gem (${(entry.item.rating || 0).toFixed(1)}★) — similar to ${uniqueSeeds.join(" & ")}`
          : `Because you watched: ${uniqueSeeds.join(" & ")}`;
      const preview = toStremioPreview(entry.item, type, reason);
      if (preview) {
        ranked.push({ preview, finalScore });
      }
    }

    ranked.sort((a, b) => b.finalScore - a.finalScore);
    return ranked.map((r) => r.preview);
  });

  return allRanked.slice(skip, skip + 20);
}
