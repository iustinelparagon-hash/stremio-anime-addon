import { TtlCache } from "./cache.js";
import { getImdbPosterUrl, getImdbBackgroundUrl, getImdbLogoUrl } from "./posters.js";
import { getImdbToKitsuMap, getKitsuToImdbMap } from "./cinemeta.js";
import { getCatalog as getKitsuCatalog } from "./kitsu.js";

const TRAKT_BASE = "https://api.trakt.tv";
const profileCache = new TtlCache(5 * 60 * 1000); // 5-minute refresh
const recoCache = new TtlCache(5 * 60 * 1000);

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

function recencyWeight(isoDate) {
  if (!isoDate) return 0.3;
  const ageDays = Math.max(0, (Date.now() - Date.parse(isoDate)) / (1000 * 60 * 60 * 24));
  return Math.exp(-ageDays / 45);
}

function buildGenreAffinity(entries, ratingMap) {
  const counts = new Map();
  for (const entry of entries) {
    const item = entry.movie || entry.show;
    if (!item?.genres?.length) continue;
    const traktId = item.ids?.trakt;
    const rating = ratingMap.get(traktId);
    if (rating !== undefined && rating <= 4) continue;

    const ratingBoost = rating ? rating / 5 : 1;
    const weight = recencyWeight(entry.last_watched_at || entry.rated_at || entry.listed_at) * ratingBoost;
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

function scoreByTaste(item, genreAffinity) {
  const genres = item.genres || [];
  let genreScore = 0;
  for (const g of genres) genreScore += genreAffinity.get(g) || 0;
  if (genres.length > 0) genreScore /= genres.length;
  const qualityBoost = item.rating ? 0.7 + item.rating / 20 : 1.0;
  return (0.4 + genreScore) * qualityBoost;
}

function toStremioPreview(item, type, reason, imdbToKitsu) {
  const imdbId = item?.ids?.imdb;
  if (!imdbId) return null;

  // Route any anime series through our animeabs: meta handler for filler tags + absolute eps
  const kitsuId = type === "series" ? imdbToKitsu?.get(imdbId) : null;
  const id = kitsuId ? `animeabs:${kitsuId}` : imdbId;

  const overview = (item.overview || "").replace(/\s+/g, " ").trim();
  const description = overview
    ? reason
      ? `${overview} — ${reason}`
      : overview
    : reason || "";

  return {
    id,
    type,
    name: item.title,
    poster: getImdbPosterUrl(imdbId),
    background: getImdbBackgroundUrl(imdbId),
    logo: getImdbLogoUrl(imdbId),
    posterShape: "poster",
    releaseInfo: item.year ? String(item.year) : undefined,
    genres: item.genres || [],
    description,
  };
}

/**
 * Load and cache the user's Trakt watched, ratings, favorites, and watchlist.
 */
async function getUserProfile(cfg, type) {
  const kind = type === "movie" ? "movie" : "show";
  const plural = type === "movie" ? "movies" : "shows";
  const key = `profile:${cfg.username}:${plural}`;

  return profileCache.getOrFetch(key, async () => {
    const slugs = [cfg.username];
    const hyphenSlug = cfg.username.replace(/_/g, "-");
    if (hyphenSlug !== cfg.username) slugs.push(hyphenSlug);

    let activeSlug = slugs[0];
    let watched = [];
    let history = [];
    let ratings = [];
    let favorites = [];
    let watchlist = [];

    for (const slug of slugs) {
      const u = encodeURIComponent(slug);
      const [w, h, r, f, wl] = await Promise.all([
        traktGet(`/users/${u}/watched/${plural}?extended=full`, cfg).catch(() => []),
        traktGet(`/users/${u}/history/${plural}?extended=full&limit=100`, cfg).catch(() => []),
        traktGet(`/users/${u}/ratings/${plural}?extended=full`, cfg).catch(() => []),
        traktGet(`/users/${u}/favorites/${plural}?extended=full`, cfg).catch(() => []),
        traktGet(`/users/${u}/watchlist/${plural}?extended=full`, cfg).catch(() => []),
      ]);
      if (w.length > 0 || h.length > 0 || r.length > 0 || f.length > 0 || wl.length > 0) {
        activeSlug = slug;
        watched = w;
        history = h;
        ratings = r;
        favorites = f;
        watchlist = wl;
        break;
      }
    }

    // Merge recent /history entries into watched if /watched missed recent scrobbles
    const watchedById = new Map();
    for (const w of watched) {
      const id = w[kind]?.ids?.trakt;
      if (id) watchedById.set(id, w);
    }
    for (const h of history) {
      const item = h[kind];
      const id = item?.ids?.trakt;
      if (!id) continue;
      const existing = watchedById.get(id);
      if (!existing) {
        watchedById.set(id, { [kind]: item, plays: 1, last_watched_at: h.watched_at });
      } else {
        existing.plays = (existing.plays || 1) + 1;
        if (h.watched_at && (!existing.last_watched_at || h.watched_at > existing.last_watched_at)) {
          existing.last_watched_at = h.watched_at;
        }
      }
    }
    watched = [...watchedById.values()];

    const watchedIds = new Set(watchedById.keys());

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

    const genreAffinity = buildGenreAffinity([...watched, ...favorites, ...ratings], ratingMap);

    return {
      activeSlug,
      kind,
      plural,
      watched,
      ratings,
      favorites,
      watchlist,
      watchedIds,
      ratingMap,
      genreAffinity,
    };
  });
}

function pickSeeds(profile, { lovedOnly = false, limit = 8 } = {}) {
  const { watched, ratings, favorites, ratingMap, kind } = profile;
  const byTraktId = new Map();

  if (!lovedOnly) {
    for (const entry of watched) {
      const item = entry[kind];
      const id = item?.ids?.trakt;
      if (!id) continue;
      const rating = ratingMap.get(id);
      if (rating !== undefined && rating <= 5) continue;

      const score =
        recencyWeight(entry.last_watched_at) *
        Math.min(2.0, 1 + Math.log10(Math.max(1, entry.plays || 1))) *
        (rating ? 0.5 + rating / 5 : 1.0);
      byTraktId.set(id, { item, score });
    }
  }

  for (const entry of favorites) {
    const item = entry[kind];
    const id = item?.ids?.trakt;
    if (!id) continue;
    const prev = byTraktId.get(id);
    const score = Math.max(prev?.score || 0, 2.4 * recencyWeight(entry.listed_at));
    byTraktId.set(id, { item, score });
  }

  for (const entry of ratings) {
    const item = entry[kind];
    const id = item?.ids?.trakt;
    const minRating = lovedOnly ? 8 : 6;
    if (!id || (entry.rating || 0) < minRating) continue;
    if (!byTraktId.has(id)) {
      const score = (entry.rating / 5) * recencyWeight(entry.rated_at);
      byTraktId.set(id, { item, score });
    }
  }

  return [...byTraktId.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

async function buildRelatedRecommendations(cfg, profile, type, seeds, imdbToKitsu) {
  if (seeds.length === 0) return [];
  const { plural, watchedIds, genreAffinity } = profile;

  const relatedLists = await Promise.all(
    seeds.map((s) =>
      traktGet(`/${plural}/${s.item.ids.trakt}/related?extended=full&limit=20`, cfg)
        .then((items) => ({ seed: s, items }))
        .catch(() => ({ seed: s, items: [] }))
    )
  );

  const candidates = new Map();
  for (const { seed, items } of relatedLists) {
    items.forEach((cand, idx) => {
      const id = cand.ids?.trakt;
      if (!id || !cand.ids?.imdb || watchedIds.has(id)) return;
      const rankScore = (1 - idx / 25) * seed.score;
      const existing = candidates.get(id) || { item: cand, score: 0, matchedSeeds: [] };
      existing.score += rankScore;
      existing.matchedSeeds.push(seed.item.title);
      candidates.set(id, existing);
    });
  }

  const ranked = [];
  for (const entry of candidates.values()) {
    const consensusBoost = 1 + (entry.matchedSeeds.length - 1) * 0.45;
    const taste = scoreByTaste(entry.item, genreAffinity);
    const finalScore = entry.score * consensusBoost * taste;
    const uniqueSeeds = [...new Set(entry.matchedSeeds)].slice(0, 2);
    const preview = toStremioPreview(
      entry.item,
      type,
      `Recommended based on: ${uniqueSeeds.join(" & ")}`,
      imdbToKitsu
    );
    if (preview) ranked.push({ preview, finalScore });
  }

  ranked.sort((a, b) => b.finalScore - a.finalScore);
  return ranked.map((r) => r.preview);
}

function titleMatchScore(title, query) {
  const t = (title || "").toLowerCase().trim();
  const q = (query || "").toLowerCase().trim();
  if (!t || !q) return 0;
  if (t === q) return 3;
  if (t.startsWith(q)) return 2;
  if (t.includes(q)) return 1;
  return 0;
}

/**
 * Unified Series search: combines Trakt series + Kitsu anime (as animeabs:),
 * ranking exact/close title matches first so neither crowds out the other.
 */
export async function searchSeriesUnified(query, skip = 0) {
  const cfg = getTraktConfig();
  const [animeResults, imdbToKitsu, kitsuToImdb, traktResults] = await Promise.all([
    getKitsuCatalog({ catalogId: "anime_popular", search: query, skip }).catch(() => []),
    getImdbToKitsuMap(),
    getKitsuToImdbMap(),
    cfg.clientId && skip === 0
      ? traktGet(`/search/show?query=${encodeURIComponent(query)}&extended=full&limit=15`, cfg).catch(
          () => []
        )
      : Promise.resolve([]),
  ]);

  const traktPreviews = [];
  const seenNames = new Set();
  const seenImdb = new Set();

  for (const entry of traktResults) {
    const show = entry.show;
    if (!show?.ids?.imdb) continue;
    if (imdbToKitsu.has(show.ids.imdb)) continue; // Handled by Kitsu animeabs:
    const key = show.title.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    seenImdb.add(show.ids.imdb);
    const preview = toStremioPreview(show, "series", "", imdbToKitsu);
    if (preview) traktPreviews.push(preview);
  }

  const filteredAnime = [];
  for (const a of animeResults) {
    const kitsuId = a.id.replace("animeabs:", "");
    const imdbId = kitsuToImdb.get(kitsuId);
    if (imdbId) {
      if (seenImdb.has(imdbId)) continue;
      seenImdb.add(imdbId);
    }
    const key = a.name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    // If this IMDb ID is a multi-season split anime (not in imdbToKitsu), use tt... so all seasons load;
    // otherwise normalize to the canonical animeabs:<kitsuId> (e.g. Fairy Tail Final Season -> 4676).
    const mappedKitsu = imdbId ? imdbToKitsu.get(imdbId) : null;
    const resolvedId = imdbId ? (mappedKitsu ? `animeabs:${mappedKitsu}` : imdbId) : a.id;
    filteredAnime.push(resolvedId === a.id ? a : { ...a, id: resolvedId });
  }

  // Interleave/sort by how closely the title matches the search query
  const combined = [
    ...traktPreviews.map((p, i) => ({ p, match: titleMatchScore(p.name, query), order: i })),
    ...filteredAnime.map((p, i) => ({ p, match: titleMatchScore(p.name, query), order: i })),
  ];
  combined.sort((a, b) => b.match - a.match || a.order - b.order);

  return combined.slice(0, 20).map((x) => x.p);
}

/**
 * Generate personalized Netflix-style catalogs for 'movie' or 'series'.
 */
export async function getPersonalizedCatalog({ type, mode = "top_picks", skip = 0 }) {
  const cfg = getTraktConfig();
  if (!cfg.clientId || !cfg.username) return [];

  const cacheKey = `reco:${cfg.username}:${type}:${mode}`;
  const allRanked = await recoCache.getOrFetch(cacheKey, async () => {
    const [profile, imdbToKitsu] = await Promise.all([
      getUserProfile(cfg, type),
      type === "series" ? getImdbToKitsuMap() : Promise.resolve(null),
    ]);

    const { kind, plural, watched, ratings, favorites, watchlist, watchedIds, genreAffinity } =
      profile;

    if (mode === "top_picks") {
      return buildRelatedRecommendations(cfg, profile, type, pickSeeds(profile, { limit: 8 }), imdbToKitsu);
    }

    if (mode === "because_watched") {
      return buildRelatedRecommendations(cfg, profile, type, pickSeeds(profile, { limit: 3 }), imdbToKitsu);
    }

    if (mode === "because_loved") {
      return buildRelatedRecommendations(
        cfg,
        profile,
        type,
        pickSeeds(profile, { lovedOnly: true, limit: 4 }),
        imdbToKitsu
      );
    }

    if (mode === "watchlist") {
      return watchlist
        .map((w) => toStremioPreview(w[kind], type, "Saved in your Trakt Watchlist", imdbToKitsu))
        .filter(Boolean);
    }

    if (mode === "trending") {
      const items = await traktGet(`/${plural}/trending?extended=full&limit=40`, cfg).catch(() => []);
      const ranked = [];
      for (const entry of items) {
        const cand = entry[kind];
        if (!cand?.ids?.imdb || watchedIds.has(cand.ids.trakt)) continue;
        const watchersBoost = 1 + Math.log10(Math.max(1, entry.watchers || 1)) * 0.25;
        const finalScore = scoreByTaste(cand, genreAffinity) * watchersBoost;
        const preview = toStremioPreview(
          cand,
          type,
          `Trending now (${entry.watchers || 0} watching)`,
          imdbToKitsu
        );
        if (preview) ranked.push({ preview, finalScore });
      }
      ranked.sort((a, b) => b.finalScore - a.finalScore);
      return ranked.map((r) => r.preview);
    }

    if (mode === "new_releases") {
      const now = Date.now();
      const minYear = new Date().getFullYear() - 1;
      const items = await traktGet(
        `/${plural}/popular?years=${minYear}-${minYear + 1}&extended=full&limit=40`,
        cfg
      ).catch(() => []);
      const ranked = [];
      for (const cand of items) {
        if (!cand?.ids?.imdb || watchedIds.has(cand.ids.trakt)) continue;
        const releaseDate = cand.released || cand.first_aired;
        if (releaseDate && Date.parse(releaseDate) > now) continue;
        const finalScore = scoreByTaste(cand, genreAffinity);
        const preview = toStremioPreview(cand, type, `New Release (${cand.year || minYear})`, imdbToKitsu);
        if (preview) ranked.push({ preview, finalScore });
      }
      ranked.sort((a, b) => b.finalScore - a.finalScore);
      return ranked.map((r) => r.preview);
    }

    if (mode === "micro_genre_1" || mode === "micro_genre_2") {
      const genresParam =
        mode === "micro_genre_1" ? "thriller,mystery,crime" : "horror,science-fiction,fantasy";
      const label =
        mode === "micro_genre_1" ? "Psychological & Dark Thrillers" : "Horror & Supernatural";
      const items = await traktGet(
        `/${plural}/popular?genres=${genresParam}&extended=full&limit=40`,
        cfg
      ).catch(() => []);
      const ranked = [];
      for (const cand of items) {
        if (!cand?.ids?.imdb || watchedIds.has(cand.ids.trakt)) continue;
        const finalScore = scoreByTaste(cand, genreAffinity);
        const preview = toStremioPreview(cand, type, label, imdbToKitsu);
        if (preview) ranked.push({ preview, finalScore });
      }
      ranked.sort((a, b) => b.finalScore - a.finalScore);
      return ranked.map((r) => r.preview);
    }

    if (mode === "favorite_creators") {
      const topSeeds = pickSeeds(profile, { lovedOnly: true, limit: 2 });
      if (topSeeds.length === 0) return [];
      const peopleLists = await Promise.all(
        topSeeds.map((s) =>
          traktGet(`/${plural}/${s.item.ids.trakt}/people`, cfg)
            .then((p) => ({ seedTitle: s.item.title, people: p }))
            .catch(() => ({ seedTitle: s.item.title, people: {} }))
        )
      );

      const creators = [];
      for (const { seedTitle, people } of peopleLists) {
        const director = people.crew?.directing?.[0]?.person;
        const lead = people.cast?.[0]?.person;
        if (director?.ids?.slug) creators.push({ person: director, seedTitle });
        if (lead?.ids?.slug) creators.push({ person: lead, seedTitle });
      }

      const creditLists = await Promise.all(
        creators.slice(0, 4).map((c) =>
          traktGet(`/people/${c.person.ids.slug}/${plural}?extended=full`, cfg)
            .then((res) => ({ creator: c, res }))
            .catch(() => ({ creator: c, res: {} }))
        )
      );

      const seen = new Set();
      const ranked = [];
      for (const { creator, res } of creditLists) {
        const credits = [...(res.crew?.directing || []), ...(res.cast || [])];
        for (const c of credits) {
          const cand = c[kind];
          const id = cand?.ids?.trakt;
          if (!id || !cand.ids?.imdb || watchedIds.has(id) || seen.has(id)) continue;
          seen.add(id);
          const finalScore = scoreByTaste(cand, genreAffinity);
          const preview = toStremioPreview(
            cand,
            type,
            `From ${creator.person.name} (${creator.seedTitle})`,
            imdbToKitsu
          );
          if (preview) ranked.push({ preview, finalScore });
        }
      }
      ranked.sort((a, b) => b.finalScore - a.finalScore);
      return ranked.map((r) => r.preview);
    }

    if (mode === "watch_it_again") {
      const sixMonthsAgo = Date.now() - 180 * 24 * 60 * 60 * 1000;
      const pool = [...favorites, ...ratings, ...watched];
      const seen = new Set();
      const older = [];
      const fallback = [];

      for (const entry of pool) {
        const item = entry[kind];
        const id = item?.ids?.trakt;
        if (!id || !item.ids?.imdb || seen.has(id)) continue;
        const userRating = profile.ratingMap.get(id);
        if (userRating !== undefined && userRating <= 6) continue; // Don't recommend disliked titles
        seen.add(id);
        const ts = Date.parse(entry.last_watched_at || entry.rated_at || entry.listed_at || "");
        const preview = toStremioPreview(item, type, "Watch It Again", imdbToKitsu);
        if (!preview) continue;
        if (ts && ts < sixMonthsAgo) older.push(preview);
        else fallback.push(preview);
      }
      return older.length > 0 ? older : fallback.reverse();
    }

    return [];
  });

  return allRanked.slice(skip, skip + 20);
}
