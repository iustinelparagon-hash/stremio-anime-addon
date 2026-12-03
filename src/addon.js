import { getCatalog, getAnimeMeta } from "./kitsu.js";
import { getPersonalizedCatalog } from "./trakt.js";

export const MANIFEST = {
  id: "com.dando.anime.absolute",
  version: "1.1.0",
  name: "Anime Absolute + Filler",
  description:
    "Anime catalog/meta with Kitsu absolute episode numbering + [FILLER] tags, plus fast-updating Netflix-style Trakt recommendations.",
  resources: [
    "catalog",
    { name: "meta", types: ["anime"], idPrefixes: ["animeabs:"] },
  ],
  types: ["anime", "movie", "series"],
  idPrefixes: ["animeabs:"],
  catalogs: [
    {
      type: "anime",
      id: "anime_popular",
      name: "Anime Popular",
      extra: [
        { name: "search", isRequired: false },
        { name: "skip", isRequired: false },
      ],
    },
    {
      type: "anime",
      id: "anime_airing",
      name: "Anime Airing",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "movie",
      id: "trakt_top_movies",
      name: "Top Picks For You",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "trakt_top_series",
      name: "Top Picks For You",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "movie",
      id: "trakt_because_movies",
      name: "Because You Watched",
      extra: [{ name: "skip", isRequired: false }],
    },
    {
      type: "series",
      id: "trakt_because_series",
      name: "Because You Watched",
      extra: [{ name: "skip", isRequired: false }],
    },
  ],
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

  const catalogMatch = pathname.match(/^\/catalog\/(anime|movie|series)\/([^/]+?)(?:\/([^/]+))?\.json$/);
  if (catalogMatch) {
    const [, type, catalogId, extra] = catalogMatch;
    const { search, skip } = parseExtraArgs(extra);
    if (type === "anime") {
      const metas = await getCatalog({ catalogId, search, skip });
      return { status: 200, headers: jsonHeaders, body: JSON.stringify({ metas }) };
    }
    const mode = catalogId.includes("because") ? "because_you_watched" : "top_picks";
    const metas = await getPersonalizedCatalog({ type, mode, skip });
    return { status: 200, headers: jsonHeaders, body: JSON.stringify({ metas }) };
  }

  const metaMatch = pathname.match(/^\/meta\/anime\/(?:animeabs|kitsu):(\d+)\.json$/);
  if (metaMatch) {
    const meta = await getAnimeMeta(metaMatch[1]);
    if (!meta) {
      return { status: 404, headers: jsonHeaders, body: JSON.stringify({ err: "Anime not found" }) };
    }
    return { status: 200, headers: jsonHeaders, body: JSON.stringify({ meta }) };
  }

  return { status: 404, headers: jsonHeaders, body: JSON.stringify({ err: "Not found" }) };
}
