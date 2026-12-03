# Stremio Anime Addon (Absolute Numbering + Filler Tags)

Custom Stremio addon built for long-running anime (`One Piece`, `Naruto`, `Bleach`, etc.):

- **Absolute Episode Numbering:** Maps all episodes under **Season 1 (`1..N`)** with `kitsu:<id>:<ep>` IDs so stream addons like **Torrentio** match absolute episode numbers instead of breaking on season splits.
- **Filler Indicators:** Tags episode titles and descriptions with `[FILLER]` or `[MIXED]` using AnimeFillerList data.
- **Zero Dependencies:** Uses built-in Node.js (`v26+`) `http` and `fetch` with in-memory TTL caching.

## Run

```powershell
cd D:\Antigravity_projects\stremio-anime-addon
node src/server.js
```

## Install in Stremio

1. Open `http://127.0.0.1:7000` in your browser and click **Install in Stremio**, **or**
2. In Stremio → **Addons** → **Add Addon**, paste:
   `http://127.0.0.1:7000/manifest.json`
3. Make sure you also have a stream addon like **Torrentio** installed (with Kitsu support enabled).

## Note on Auto-Skip Intro / Outro

Stremio's addon protocol does not allow addons to seek or skip video timestamps during playback. For auto-skipping anime OPs/EDs, pair this addon with **Stremio Enhanced + AniSkip** on desktop or **MPV** with an AniSkip script.
