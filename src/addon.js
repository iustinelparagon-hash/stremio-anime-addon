import { getAnimeMeta } from "./kitsu.js";
import { getPersonalizedCatalog, searchSeriesUnified } from "./trakt.js";

export const MANIFEST = {
  id: "com.dando.anime.absolute",
  version: "2.0.0",
  name: "Netflix Feed + Anime Filler",
  description:
    "Netflix-ordered Trakt recommendations for Movies & Series, unified Series/Anime search, [FILLER] tags, and 100-episode anime grouping.",
  resources: [
    "catalog",
    { name: "meta", types: ["series"], idPrefixes: ["animeabs:"] },
  ],
  types: ["movie", "series"],
  idPrefixes: ["animeabs:"],
  catalogs: [
    // 2. Top Picks for You (Series also handles unified Series + Anime search)
    {
      type: "movie",
      id: "top_picks_movies",
      name: "Top Picks for You",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "top_picks_series",
      name: "Top Picks for You",
      extra: [
        { name: "search", isRequired: false },
        { name: "skip", isRequired: false },
      ],
    },
    // 3. Trending Now
    {
      type: "movie",
      id: "trending_movies",
      name: "Trending Now",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "trending_series",
      name: "Trending Now",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 4. My List
    {
      type: "movie",
      id: "my_list_movies",
      name: "My List",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "my_list_series",
      name: "My List",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 5. Because You Watched
    {
      type: "movie",
      id: "because_watched_movies",
      name: "Because You Watched",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "because_watched_series",
      name: "Because You Watched",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 6. New Releases
    {
      type: "movie",
      id: "new_releases_movies",
      name: "New Releases",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "new_releases_series",
      name: "New Releases",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 7. Micro-Genre 1
    {
      type: "movie",
      id: "micro_1_movies",
      name: "Psychological & Dark Thrillers",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "micro_1_series",
      name: "Psychological & Dark Thrillers",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 8. Because You Loved
    {
      type: "movie",
      id: "because_loved_movies",
      name: "Because You Loved",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "because_loved_series",
      name: "Because You Loved",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 9. Micro-Genre 2
    {
      type: "movie",
      id: "micro_2_movies",
      name: "Horror & Supernatural",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "micro_2_series",
      name: "Horror & Supernatural",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 10. From Your Favorite Creators
    {
      type: "movie",
      id: "creators_movies",
      name: "From Your Favorite Creators",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "creators_series",
      name: "From Your Favorite Creators",
      extra: [{ name: "skip", isRequired: false }],
    },
    // 11. Watch It Again
    {
      type: "movie",
      id: "watch_again_movies",
      name: "Watch It Again",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "watch_again_series",
      name: "Watch It Again",
      extra: [{ name: "skip", isRequired: false }],
    },
  ],
};

const CATALOG_MODE_MAP = {
  top_picks_movies: "top_picks",
  top_picks_series: "top_picks",
  trending_movies: "trending",
  trending_series: "trending",
  my_list_movies: "watchlist",
  my_list_series: "watchlist",
  because_watched_movies: "because_watched",
  because_watched_series: "because_watched",
  new_releases_movies: "new_releases",
  new_releases_series: "new_releases",
  micro_1_movies: "micro_genre_1",
  micro_1_series: "micro_genre_1",
  because_loved_movies: "because_loved",
  because_loved_series: "because_loved",
  micro_2_movies: "micro_genre_2",
  micro_2_series: "micro_genre_2",
  creators_movies: "favorite_creators",
  creators_series: "favorite_creators",
  watch_again_movies: "watch_it_again",
  watch_again_series: "watch_it_again",
};

function parseExtraArgs(extraSegment) {
  const params = new URLSearchParams(extraSegment || "");
  return {
    search: params.get("search") || "",
    skip: Number(params.get("skip") || 0) || 0,
  };
}

/**
 * Platform-agnostic Stremio addon request router.
 * Returns { status, headers, body }.
 */
export async function handleAddonRequest(pathname, origin) {
  const jsonHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Cache-Control": "public, max-age=300",
  };

  if (pathname === "/" || pathname === "/index.html") {
    const manifestUrl = `${origin}/manifest.json`;
    return {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
      body: `<!doctype html>
<html>
<head><meta charset="utf-8"><title>${MANIFEST.name}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 16px;background:#0f1117;color:#e6e8ef;">
  <h1>${MANIFEST.name}</h1>
  <p>${MANIFEST.description}</p>
  <p>Copy this URL into Stremio → <b>Addons</b> → <b>+ Add Addon</b>:</p>
  <p><code style="display:block;padding:12px;background:#1b1f2a;border-radius:8px;word-break:break-all;">${manifestUrl}</code></p>
</body>
</html>`,
    };
  }

  if (pathname === "/manifest.json") {
    return { status: 200, headers: jsonHeaders, body: JSON.stringify(MANIFEST) };
  }

  if (pathname === "/health") {
    const cid = (process.env.TRAKT_CLIENT_ID || "").trim();
    const user = (process.env.TRAKT_USERNAME || "").trim();
    return {
      status: 200,
      headers: jsonHeaders,
      body: JSON.stringify({
        ok: true,
        version: MANIFEST.version,
        hasTraktClientId: Boolean(cid),
        hasTraktUsername: Boolean(user),
      }),
    };
  }

  const catalogMatch = pathname.match(/^\/catalog\/(movie|series)\/([^/]+?)(?:\/([^/]+))?\.json$/);
  if (catalogMatch) {
    const [, type, catalogId, extra] = catalogMatch;
    const { search, skip } = parseExtraArgs(extra);
    if (search && type === "series") {
      const metas = await searchSeriesUnified(search, skip);
      return { status: 200, headers: jsonHeaders, body: JSON.stringify({ metas }) };
    }
    const mode = CATALOG_MODE_MAP[catalogId] || "top_picks";
    const metas = await getPersonalizedCatalog({ type, mode, skip });
    return { status: 200, headers: jsonHeaders, body: JSON.stringify({ metas }) };
  }

  const metaMatch = pathname.match(/^\/meta\/(?:series|anime)\/(?:animeabs|kitsu):(\d+)\.json$/);
  if (metaMatch) {
    const meta = await getAnimeMeta(metaMatch[1]);
    if (!meta) {
      return { status: 404, headers: jsonHeaders, body: JSON.stringify({ err: "Anime not found" }) };
    }
    return { status: 200, headers: jsonHeaders, body: JSON.stringify({ meta }) };
  }

  return { status: 404, headers: jsonHeaders, body: JSON.stringify({ err: "Not found" }) };
}
