import { TtlCache } from "./cache.js";
import { getFillerMap } from "./filler.js";
import { getCinemetaEnrichment, getKitsuToImdbMap } from "./cinemeta.js";
import { getImdbPosterUrl, getImdbBackgroundUrl, getImdbLogoUrl } from "./posters.js";

const KITSU_BASE = "https://kitsu.io/api/edge";
const catalogCache = new TtlCache(15 * 60 * 1000); // 15 minutes
const metaCache = new TtlCache(30 * 60 * 1000); // 30 minutes

// Continuous long-running anime split across multiple Kitsu IDs
const CHAINED_KITSU_SERIES = {
  "4676": ["4676", "8203", "13658"], // Fairy Tail (1-175, 176-277, 278-328)
  "818": ["818", "5971", "7253", "10083", "12553", "41079"], // Gintama (1-367)
};

const KITSU_HEADERS = {
  Accept: "application/vnd.api+json",
  "User-Agent": "StremioAnimeAddon/1.0",
};

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: KITSU_HEADERS,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Kitsu API error ${res.status} for ${url}`);
  }
  return res.json();
}

function pickTitle(attrs) {
  return (
    attrs.titles?.en ||
    attrs.canonicalTitle ||
    attrs.titles?.en_jp ||
    attrs.titles?.ja_jp ||
    "Unknown Anime"
  );
}

function toMetaPreview(item, imdbMap) {
  const attrs = item.attributes || {};
  const year = attrs.startDate ? attrs.startDate.slice(0, 4) : undefined;
  const imdbId = imdbMap?.get(String(item.id));
  const kitsuPoster =
    attrs.posterImage?.large || attrs.posterImage?.medium || attrs.posterImage?.original;
  return {
    id: `animeabs:${item.id}`,
    type: "series",
    name: pickTitle(attrs),
    poster: getImdbPosterUrl(imdbId) || kitsuPoster,
    background:
      getImdbBackgroundUrl(imdbId) ||
      attrs.coverImage?.original ||
      attrs.coverImage?.large ||
      undefined,
    logo: getImdbLogoUrl(imdbId),
    posterShape: "poster",
    description: (attrs.synopsis || "").replace(/\s+/g, " ").trim(),
    releaseInfo: year,
  };
}

/**
 * Fetch a Stremio catalog page from Kitsu.
 */
export async function getCatalog({ catalogId, search = "", skip = 0 }) {
  const cacheKey = `${catalogId}:${search}:${skip}`;
  return catalogCache.getOrFetch(cacheKey, async () => {
    const params = new URLSearchParams({
      "page[limit]": "20",
      "page[offset]": String(skip),
    });

    if (search) {
      params.set("filter[text]", search);
    } else if (catalogId === "anime_airing") {
      params.set("filter[status]", "current");
      params.set("sort", "-userCount");
    } else {
      params.set("sort", "-userCount");
    }

    const [data, imdbMap] = await Promise.all([
      fetchJson(`${KITSU_BASE}/anime?${params.toString()}`),
      getKitsuToImdbMap(),
    ]);
    let items = data.data || [];
    if (search) {
      // Put main TV series before Specials/OVAs and sort by popularity
      items = [...items].sort((a, b) => {
        const aTv = a.attributes?.subtype === "TV" ? 1 : 0;
        const bTv = b.attributes?.subtype === "TV" ? 1 : 0;
        if (aTv !== bTv) return bTv - aTv;
        return (b.attributes?.userCount || 0) - (a.attributes?.userCount || 0);
      });
    }
    return items.map((item) => toMetaPreview(item, imdbMap));
  });
}

/**
 * Fetch all Kitsu episodes for an anime using batched parallel requests.
 */
async function fetchAllEpisodes(kitsuId) {
  const pageSize = 20;
  const firstPage = await fetchJson(
    `${KITSU_BASE}/anime/${kitsuId}/episodes?page[limit]=${pageSize}&page[offset]=0&sort=number`
  );

  const total = firstPage.meta?.count || 0;
  const all = [...(firstPage.data || [])];
  if (total <= pageSize) return all;

  const offsets = [];
  for (let offset = pageSize; offset < total; offset += pageSize) {
    offsets.push(offset);
  }

  // Fetch remaining pages in batches of 8 to stay fast without rate-limiting
  const batchSize = 8;
  for (let i = 0; i < offsets.length; i += batchSize) {
    const batch = offsets.slice(i, i + batchSize);
    const pages = await Promise.all(
      batch.map((offset) =>
        fetchJson(
          `${KITSU_BASE}/anime/${kitsuId}/episodes?page[limit]=${pageSize}&page[offset]=${offset}&sort=number`
        ).catch(() => ({ data: [] }))
      )
    );
    for (const p of pages) {
      if (p.data) all.push(...p.data);
    }
  }

  return all;
}

/**
 * Build full Stremio meta object with absolute episode numbering (season 1) and filler tags.
 */
export async function getAnimeMeta(kitsuId) {
  return metaCache.getOrFetch(`meta:${kitsuId}`, async () => {
    const animeRes = await fetchJson(`${KITSU_BASE}/anime/${kitsuId}?include=genres`);
    const item = animeRes.data;
    if (!item) return null;

    const attrs = item.attributes || {};
    const title = pickTitle(attrs);
    const candidateTitles = [
      attrs.titles?.en,
      attrs.canonicalTitle,
      attrs.titles?.en_jp,
      ...(attrs.abbreviatedTitles || []),
    ];

    const year = attrs.startDate ? attrs.startDate.slice(0, 4) : undefined;
    const partIds = CHAINED_KITSU_SERIES[String(kitsuId)] || [String(kitsuId)];
    const partEpisodes = await Promise.all(partIds.map((pid) => fetchAllEpisodes(pid)));

    // Flatten chained parts into a sequential global episode list while keeping each part's kitsuId:epNum for streams
    const episodes = [];
    let globalOffset = 0;
    for (let pIdx = 0; pIdx < partIds.length; pIdx++) {
      const partId = partIds[pIdx];
      const list = partEpisodes[pIdx]
        .filter((ep) => ep.attributes?.number)
        .sort((a, b) => a.attributes.number - b.attributes.number);
      let maxInPart = 0;
      for (const ep of list) {
        const localEp = ep.attributes.number;
        if (localEp > maxInPart) maxInPart = localEp;
        episodes.push({
          ...ep,
          _streamId: `kitsu:${partId}:${localEp}`,
          _globalEp: globalOffset + localEp,
        });
      }
      globalOffset += maxInPart;
    }

    const [fillerMap, cmeta] = await Promise.all([
      getFillerMap(candidateTitles),
      getCinemetaEnrichment(kitsuId, title, year, episodes.length),
    ]);

    const genres = (animeRes.included || [])
      .filter((inc) => inc.type === "genres")
      .map((g) => g.attributes?.name)
      .filter(Boolean);

    const fallbackThumb =
      attrs.coverImage?.large ||
      attrs.coverImage?.original ||
      attrs.posterImage?.large ||
      attrs.posterImage?.medium ||
      undefined;

    const videos = [];
    const seenEpNumbers = new Set();

    for (const ep of episodes) {
      const epAttrs = ep.attributes || {};
      const epNum = ep._globalEp || epAttrs.number;
      if (!epNum || seenEpNumbers.has(epNum)) continue;
      seenEpNumbers.add(epNum);

      const isFiller = fillerMap.filler.has(epNum);
      const isMixed = fillerMap.mixed.has(epNum);

      let prefix = "";
      let statusNote = "";
      if (isFiller) {
        prefix = "[FILLER] ";
        statusNote = "FILLER EPISODE — Safe to skip.\n\n";
      } else if (isMixed) {
        prefix = "[MIXED] ";
        statusNote = "MIXED CANON/FILLER — Contains both canon and filler.\n\n";
      }

      const rawTitle = epAttrs.canonicalTitle || epAttrs.titles?.en || `Episode ${epNum}`;
      const airTs = epAttrs.airdate ? Date.parse(epAttrs.airdate) : NaN;
      const released = Number.isFinite(airTs) ? new Date(airTs).toISOString() : undefined;

      // Group long-running anime (>100 eps) into 100-episode seasons for easy navigation
      // while keeping absolute episode numbers and kitsu:<id>:<epNum> for streams.
      const seasonGroup = episodes.length > 100 ? Math.ceil(epNum / 100) : 1;

      videos.push({
        id: ep._streamId || `kitsu:${kitsuId}:${epNum}`,
        title: `${prefix}${rawTitle}`,
        season: seasonGroup,
        episode: epNum,
        released,
        overview: `${statusNote}${epAttrs.synopsis || ""}`.trim(),
        thumbnail:
          cmeta.epThumbs.get(epNum) ||
          epAttrs.thumbnail?.original ||
          epAttrs.thumbnail?.large ||
          epAttrs.thumbnail?.medium ||
          fallbackThumb,
      });
    }

    videos.sort((a, b) => a.episode - b.episode);

    return {
      id: `animeabs:${kitsuId}`,
      type: "series",
      name: title,
      logo: cmeta.logo,
      poster:
        cmeta.poster ||
        attrs.posterImage?.large ||
        attrs.posterImage?.medium ||
        attrs.posterImage?.original,
      background: cmeta.background || attrs.coverImage?.original || attrs.coverImage?.large || undefined,
      description: attrs.synopsis || "",
      releaseInfo: year,
      genres,
      runtime: attrs.episodeLength ? `${attrs.episodeLength} min` : undefined,
      videos,
    };
  });
}
