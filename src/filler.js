import { TtlCache } from "./cache.js";

const fillerCache = new TtlCache(6 * 60 * 60 * 1000); // 6 hours
const directoryCache = new TtlCache(24 * 60 * 60 * 1000); // 24 hours

const SLUG_OVERRIDES = {
  "naruto shippuuden": "naruto-shippuden",
  "naruto: shippuden": "naruto-shippuden",
  "boruto: naruto next generations": "boruto-naruto-next-generations",
  "hunter x hunter (2011)": "hunter-x-hunter",
  "shingeki no kyojin": "attack-on-titan",
  "boku no hero academia": "my-hero-academia",
  "kimetsu no yaiba": "demon-slayer-kimetsu-no-yaiba",
  "jujutsu kaisen": "jujutsu-kaisen",
  "bleach: sennen kessen-hen": "bleach-thousand-year-blood-war",
  "dragon ball z": "dragon-ball-z",
  "dragon ball super": "dragon-ball-super",
  "one piece": "one-piece",
  "naruto": "naruto",
  "bleach": "bleach",
  "detective conan": "detective-conan",
  "fairy tail": "fairy-tail",
  "black clover": "black-clover",
  "gintama": "gintama",
};

function normalizeTitle(title) {
  return title
    .toLowerCase()
    .replace(/\(tv\)/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function toSlug(title) {
  const normalized = title.trim().toLowerCase();
  if (SLUG_OVERRIDES[normalized]) {
    return SLUG_OVERRIDES[normalized];
  }
  return normalized
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Fetch and cache the complete AnimeFillerList /shows directory (normalizedTitle -> slug).
 */
async function getShowDirectory() {
  return directoryCache.getOrFetch(
    "afl-directory",
    async () => {
      const map = new Map();
      try {
        const res = await fetch("https://www.animefillerlist.com/shows", {
          headers: { "User-Agent": "StremioAnimeAddon/1.0" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return map;
        const html = await res.text();
        const linkRegex = /href="\/shows\/([a-z0-9-]+)"[^>]*>([^<]+)<\/a>/gi;
        let m;
        while ((m = linkRegex.exec(html)) !== null) {
          const slug = m[1];
          const name = m[2].trim();
          if (slug && name) {
            map.set(normalizeTitle(name), slug);
          }
        }
      } catch {
        // Ignore network errors and rely on direct slug fallback
      }
      return map;
    },
    { shouldCache: (map) => map.size > 0 }
  );
}

/**
 * Expand episode range tokens like "1-3, 5, 10-12" into a Set of integers.
 */
function parseEpisodeRanges(text, targetSet) {
  const parts = text.split(",");
  for (const raw of parts) {
    const token = raw.trim();
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      for (let i = start; i <= end && i - start < 2000; i++) {
        targetSet.add(i);
      }
    } else if (/^\d+$/.test(token)) {
      targetSet.add(Number(token));
    }
  }
}

/**
 * Parse AnimeFillerList HTML into Sets of filler and mixed episode numbers.
 */
function parseFillerHtml(html) {
  const filler = new Set();
  const mixed = new Set();

  const fillerMatch = html.match(/class="filler"[\s\S]*?class="Episodes"[^>]*>([\s\S]*?)<\/span>/i);
  if (fillerMatch) {
    const clean = fillerMatch[1].replace(/<[^>]+>/g, " ");
    parseEpisodeRanges(clean, filler);
  }

  const mixedMatch = html.match(/class="mixed_canon\/filler"[\s\S]*?class="Episodes"[^>]*>([\s\S]*?)<\/span>/i);
  if (mixedMatch) {
    const clean = mixedMatch[1].replace(/<[^>]+>/g, " ");
    parseEpisodeRanges(clean, mixed);
  }

  return { filler, mixed };
}

/**
 * Fetch filler & mixed episode sets for a list of candidate titles.
 * Matches against AnimeFillerList's full directory as well as direct slugs.
 */
export async function getFillerMap(candidateTitles) {
  const cleanTitles = candidateTitles.filter(Boolean);
  if (cleanTitles.length === 0) {
    return { filler: new Set(), mixed: new Set(), sourceUrl: null };
  }

  const directory = await getShowDirectory();
  const slugSet = new Set();
  for (const t of cleanTitles) {
    const dirSlug = directory.get(normalizeTitle(t));
    if (dirSlug) slugSet.add(dirSlug);
    const directSlug = toSlug(t);
    if (directSlug) slugSet.add(directSlug);
  }

  const slugs = [...slugSet];
  if (slugs.length === 0) {
    return { filler: new Set(), mixed: new Set(), sourceUrl: null };
  }

  const cacheKey = slugs.join("|");
  return fillerCache.getOrFetch(cacheKey, async () => {
    for (const slug of slugs) {
      const url = `https://www.animefillerlist.com/shows/${slug}`;
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": "StremioAnimeAddon/1.0" },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) continue;
        const html = await res.text();
        const parsed = parseFillerHtml(html);
        if (parsed.filler.size > 0 || parsed.mixed.size > 0) {
          return { ...parsed, sourceUrl: url };
        }
      } catch {
        // Ignore network/timeout errors and try next slug
      }
    }
    return { filler: new Set(), mixed: new Set(), sourceUrl: null };
  });
}
