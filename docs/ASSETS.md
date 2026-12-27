# Asset Library

Vizpex keeps a predictable, local media library so agents can search, place and align assets without guessing folder names. The library is plain files on disk under `VIZPEX_ASSET_ROOT` (default `~/VizpexAssets`) plus a generated `assets_manifest.json` (schema **v2.0**).

Nothing is bundled or downloaded at install time. A curated **97-entry starter catalog** describes the slots to fill; you add your own licensed files (or fetch from optional env-gated providers) and run the ingest script to index them.

## Folder layout — 30 leaf folders

`scripts/setup_folders.py` creates 12 top-level categories containing **30 leaf folders**: 29 content leaves plus `99_Normalized_Cache` (derived transcode/proxy cache, never catalogued). The same lists are exported from `src/assets/schema.ts` (`ASSET_TOP_FOLDERS`, `ASSET_LEAF_FOLDERS`, `ASSET_KIND_BY_TOP`, `FOLDER_LABELS`) and asserted consistent by the test-suite.

| Top folder | Kind | Leaf folders (count) |
| --- | --- | --- |
| `01_BRoll` | `broll` | `broll_people`, `broll_city`, `broll_nature`, `broll_tech` (4) |
| `02_SFX` | `sfx` | `transitions`, `impacts`, `whooshes`, `ui_clicks`, `ambience` (5) |
| `03_Music` | `music` | `trending_beats`, `cinematic`, `lofi_vlog` (3) |
| `04_MOGRTs` | `mogrt` | `titles_lower_thirds`, `social_overlays`, `subscribe_ctas` (3) |
| `05_Overlays` | `overlay` | `film_grain`, `light_leaks`, `dust_scratches` (3) |
| `06_LUTs` | `lut` | `cinematic`, `social_pop` (2) |
| `07_Graphics_Icons` | `graphic` | `arrows_annotations`, `emoji_stickers`, `shapes_badges`, `social_ui` (4) |
| `08_Textures_Paper` | `texture` | `paper_grain`, `torn_edges` (2) |
| `09_Fonts` | `font` | `font_packs` (1) |
| `10_Rendered_Alpha_VFX` | `alpha_vfx` | `alpha_overlays` (1) |
| `11_Premiere_FX_Templates` | `fx_template` | `fx_packs` (1) |
| `99_Normalized_Cache` | `cache` | itself (1, generated, never catalogued) |

Allowed extensions per kind live in `ASSET_EXTENSIONS` (for example `broll`: `mp4, mov, webm, mkv, m4v`; `sfx`/`music`: `wav, mp3, m4a, aac, flac, ogg, aiff, aif`; `lut`: `cube, 3dl, look, json`; `font`: `ttf, otf, woff2, woff, json`). Files directly in top-level folders or in unknown subfolders are ignored by ingest.

## Quick start

```bash
# 1. Create the folder tree (and an empty manifest v2.0)
python3 scripts/setup_folders.py --root ~/VizpexAssets

# 2. Drop your licensed files into the leaf folders (optional: fetch stock with env-gated keys)
#    ~/VizpexAssets/01_BRoll/broll_city/skyline_drone.mp4

# 3. Index everything
python3 scripts/ingest_and_index.py --root ~/VizpexAssets

# 4. Check from the MCP server
vizpex-mcp doctor
# then call vizpex.assets.stats / vizpex.assets.search through vizpex.invoke_tool
```

`setup_folders.py` flags: `--root DIR`, `--dry-run`, `--no-manifest`, `--json`. It is idempotent. If `assets_manifest.json` is missing it writes an empty v2.0 manifest; existing manifests are left untouched.

## Starter catalog (`assets-schema/catalog.json`)

- Schema `1.0`, **97 entries** covering all 29 content leaf folders (`leaf_folder_count: 30`, `catalog_entry_count: 97`).
- Each entry has `id` (e.g. `sfx.transition.whoosh_air_fast`), `title`, `folder`, `kind`, suggested `filename`, `tags`, `duration_sec`, `description`, `source`, `license`, optional `resolution`, `audio_type`, `bpm`, `text_fields`, `peak_offset_sec`.
- Kind distribution: `broll` 20, `sfx` 20, `music` 9, `mogrt` 9, `graphic` 9, `overlay` 8, `lut` 5, `texture` 5, `font` 5, `alpha_vfx` 5, `fx_template` 2.
- **All 20 SFX entries carry a suggested `peak_offset_sec`** — the time from clip start to the transient peak — so whooshes, impacts and risers can be placed so the hit lands on a cut even before you have the real file. Ingest measures the real file and stores the measured value.

Catalog entries describe intent, not downloaded media. Licences in the catalog are suggestions; verify the licence of every file you place in the library.

## Manifest v2.0 (`assets_manifest.json`)

Written by `scripts/ingest_and_index.py` and validated by `src/assets/schema.ts` (`validateManifest`):

```json
{
  "schema_version": "2.0",
  "generated_at": "2026-12-27T10:00:00.000Z",
  "asset_root": "/Users/you/VizpexAssets",
  "library": "vizpex-asset-library",
  "leaf_folder_count": 30,
  "counts": {
    "total": 3,
    "by_kind": { "broll": 1, "sfx": 2 },
    "by_folder": { "01_BRoll/broll_city": 1, "02_SFX/whooshes": 1, "02_SFX/impacts": 1 },
    "total_bytes": 18273645,
    "total_duration_sec": 14.2
  },
  "entries": [
    {
      "id": "ast_…",
      "title": "Skyline drone",
      "rel_path": "01_BRoll/broll_city/skyline_drone.mp4",
      "folder": "01_BRoll/broll_city",
      "kind": "broll",
      "format": "mp4",
      "bytes": 10485760,
      "sha256": "…",
      "duration_sec": 6.0,
      "width": 1920,
      "height": 1080,
      "fps": 30,
      "has_alpha": false,
      "audio": null,
      "tags": ["skyline", "city", "drone", "broll_city"],
      "catalog_id": "broll.city.skyline_drone",
      "source": "catalog",
      "added_at": "2026-12-27T10:00:00.000Z",
      "updated_at": "2026-12-27T10:00:00.000Z"
    }
  ],
  "catalog": {
    "catalog_version": "1.0",
    "expected_entries": 97,
    "matched_entries": 1,
    "missing_catalog_ids": ["…"]
  }
}
```

Per-entry fields:

| Field | Notes |
| --- | --- |
| `id`, `rel_path` (forward slashes), `folder`, `kind`, `format`, `bytes`, `sha256` | Always present. `sha256` lets ingest keep metadata for unchanged files. |
| `duration_sec`, `width`, `height`, `fps`, `has_alpha` | From ffprobe; `null` when unknown or probing was skipped/failed. |
| `audio` | `{ channels, sample_rate, peak_db?, peak_offset_sec?, loudness_lufs? }` for files with audio. `peak_offset_sec` is seconds from clip start to the absolute peak (measured at 8 kHz mono PCM; fallback to the catalog suggestion then half the duration for SFX). |
| `tags` | Catalog tags plus tokens from the filename and folder. |
| `catalog_id` | Matched catalog entry id, or `null`. |
| `source` | `catalog` when matched, otherwise `local` (or the provider name). |

Ingest also writes `<root>/catalog_index.json` with per-slot presence and unmatched files. `vizpex.assets.ingest` and `vizpex.assets.stats` expose the same data through MCP.

### Catalog matching

`ingest_and_index.py` matches each file to a catalog entry in the same leaf folder:

1. Exact filename match (`filename` in the catalog entry), else
2. token overlap (Jaccard-style score `overlap / catalog_tokens`) of filename tokens against title + id + tags ≥ 0.5.

Matched files inherit the catalog `title`, `tags` and `catalog_id`. Unmatched files get a prettified filename title, the folder kind, filename/folder tags and `catalog_id: null`.

### Ingest options

```text
python3 scripts/ingest_and_index.py --root DIR [--catalog catalog.json]
    [--ffmpeg PATH] [--ffprobe PATH] [--no-probe] [--no-peak-detect] [--timeout SEC] [--json]
```

- `--no-probe` skips ffprobe/FFmpeg peak detection and copies catalog suggestions for duration/peak (fast re-index for large libraries).
- `--no-peak-detect` keeps probing but skips audio peak measurement.
- Output is a single JSON object with counts, elapsed time and the manifest path; exit code is non-zero on failure.

## Searching

`AssetLibrary.search(query)` in `src/assets/manifest.ts` performs ranked keyword search over the manifest. Query fields: `query`, `kind`, `top_folder`, `folder`, `tags` (all required), `min_duration_sec`, `max_duration_sec`, `peak_near_sec` + `peak_window_sec`, `catalog_only`, `limit` (1–100, default 15 through MCP; 20 in the library).

- A query term must match the title, tags, relative path or kind of an entry (every term must match at least one field). Exact title hits score 6, title prefixes 3, exact tags 4, partial tags 2, path tokens 2, kind-name hits 4.
- `peak_near_sec` switches on SFX alignment mode: only entries with a measured `peak_offset_sec` qualify, and entries whose transient can land exactly on the target (`start_sec = target − peak_offset ≥ 0`) get a bonus.
- An empty query lists entries filtered only by the supplied facets (score 1).
- Results: `{ ok: true, total, returned, query, hits: [{ entry, score, matched_terms }], hint? }`. `hint` appears when no manifest exists (run `scaffold_folders` → add media → `ingest`) or nothing matched.
- `searchCatalog({ query, kind, folder, limit })` searches the 97-entry starter catalog even before any media is indexed.
- `stats(missingLeafFolders)` reports manifest schema version, entry count, bytes, duration, matched/missing catalog counts, SFX entries with peak data and missing leaf folders.

## Asset MCP tools

All are invoked through `vizpex.invoke_tool` (domain `assets`):

| Tool | Side effect | Arguments / purpose |
| --- | --- | --- |
| `vizpex.assets.layout` | none | – · Canonical top folders, 30 leaf folders and which exist under the asset root. |
| `vizpex.assets.list_catalog` | none | `query?`, `kind?`, `folder?`, `limit?`, `offset?` · Paginated 97-entry starter catalog. |
| `vizpex.assets.get` | none | `id_or_rel_path` · One manifest entry (with absolute path and catalog metadata when matched) or a catalog entry. |
| `vizpex.assets.search` | none | `query?`, `kind?`, `top_folder?`, `folder?`, `tags?`, `min_duration_sec?`, `max_duration_sec?`, `peak_near_sec?`, `peak_window_sec?`, `catalog_only?`, `limit?` · Ranked search (see above). |
| `vizpex.assets.stats` | none | – · Manifest coverage, counts by kind/folder, SFX peak coverage, missing leaf folders, starter catalog status. |
| `vizpex.assets.sfx_align` | none | `target_sec`, `query?`, `kind?` (`sfx` default, `music`, `sfx_or_music`), `window_sec?`, `limit?` · Finds SFX whose peak can land on `target_sec` and reports the placement (`start_sec`, trim) for each hit; falls back to catalog suggestions when the manifest is empty. |
| `vizpex.assets.sfx_place_aligned` | project | `sfx_id`, `target_sec`, `sequence_id?`, `track_id?`, `volume_db?`, `fade_out_sec?`, `expected_revision` · Adds the SFX/music clip to an audio track so its transient lands on `target_sec` (trims the head when needed). |
| `vizpex.assets.scaffold_folders` | filesystem | `root?`, `dry_run?` · Runs `setup_folders.py` (30 leaf folders + empty manifest v2.0 if missing). |
| `vizpex.assets.ingest` | filesystem | `root?`, `probe_duration?` (default true), `no_peak_detect?` · Runs `ingest_and_index.py` and returns refreshed stats. |
| `vizpex.assets.reload` | filesystem | – · Re-reads `assets_manifest.json` from disk. |
| `vizpex.assets.provider_status` | none | – · Which optional providers have keys configured (never echoes keys). |
| `vizpex.assets.fetch_stock` | filesystem | `provider`, `query`, `count?`, `kind?`, `folder?`, `min_duration_sec?`, `orientation?`, `reingest?` · Runs `fetch_assets_cli.py` with the configured key and returns downloaded items. |

## Optional stock providers

`scripts/fetch_assets_cli.py` and `vizpex.assets.fetch_stock` download from external providers **only** when the matching environment variable is set. Without it the call fails with `PROVIDER_NOT_CONFIGURED` and offline workflows continue unaffected.

| Provider | Env variable | Default kind | Default folder | Notes |
| --- | --- | --- | --- | --- |
| `pexels` | `PEXELS_API_KEY` | `broll` | `01_BRoll/broll_city` | Video search; respects `--orientation` and `--min-duration`. |
| `pixabay` | `PIXABAY_API_KEY` | `broll` | `01_BRoll/broll_city` | Video or music depending on `--kind`. |
| `freesound` | `FREESOUND_API_KEY` | `sfx` | `02_SFX/whooshes` | Audio previews (mp3/ogg); respects `--min-duration`. |
| `unsplash` | `UNSPLASH_ACCESS_KEY` | `texture` | `08_Textures_Paper/paper_grain` | Photos (jpg); download triggers the Unsplash API download endpoint. |

```text
python3 scripts/fetch_assets_cli.py --provider pexels --query "office team" --count 3 \
    [--kind broll|sfx|music|texture] [--folder 01_BRoll/broll_people] \
    [--min-duration 4] [--orientation landscape|portrait|square] \
    [--root ~/VizpexAssets] [--no-reingest] [--json]
```

Rules and errors:

- `--count` must be 1–20; files are saved under a slugged query name with a collision suffix (`_2`, `_3`, …). Existing files are never overwritten.
- `--folder` must be one of the 29 content leaf folders (`INVALID_FOLDER`); `99_Normalized_Cache` is rejected. A folder whose kind conflicts with `--kind` is rejected (`FOLDER_KIND_MISMATCH`).
- `NO_RESULTS`, `FETCH_FAILED`, `INVALID_ARGUMENTS` and `PROVIDER_NOT_CONFIGURED` are returned as structured errors with non-zero exit.
- Unless `--no-reingest` is given, the script re-runs ingest and returns the updated manifest counts. Downloaded items include provider attribution fields in the result JSON (not in the manifest); check each provider's licence and attribution requirements before publishing.
- Respect provider rate limits and terms. Vizpex does not bundle keys, proxies or scrapers.

## MOGRT and NLE plugin registries

Two additional read-only catalogs describe non-media assets:

- **`assets-schema/mogrt_registry.json`** — 9 motion-graphics templates (titles/lower thirds, social overlays, subscribe CTAs) with install folder (`04_MOGRTs/...`), file name, category, default duration, `text_fields` (field name, label, default value, max chars) and a `remotion_fallback` composition (for example `HookAndCTACard`) so every template can be produced locally without proprietary plugins.
- **`assets-schema/premiere_plugins_registry.json`** — 8 optional effect/transition template packs (`fx_template_pack`, `lut_pack`, …) with folder `11_Premiere_FX_Templates/fx_packs`, `required: false`, `builtin_fallback` tool names (for example `vizpex.transition.apply_zoomin`, `vizpex.media.xfade`) and notes. The registry filename and the `11_Premiere_FX_Templates` folder name are data-schema identifiers kept for compatibility with existing libraries.

Neither registry is required for editing: Remotion compositions and FFmpeg xfades cover every listed fallback.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIZPEX_ASSET_ROOT` | `~/VizpexAssets` | Library root for all tools and scripts (scripts also accept `--root`). |
| `VIZPEX_FFMPEG` / `VIZPEX_FFPROBE` | `ffmpeg` / `ffprobe` | Used by ingest and fetch scripts. |
| `VIZPEX_PYTHON` | `python3` | Interpreter used when MCP tools run helper scripts. |
| `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `UNSPLASH_ACCESS_KEY` | unset | Enable optional providers only. |

## Import an existing Reel Studio inventory

An existing Reel Studio manifest can be indexed without copying or moving its
media:

```sh
python3 scripts/import_reel_manifest.py --root /path/to/workspace --source /path/to/workspace/assets/manifest.json
```

The command creates `/path/to/workspace/assets_manifest.json` only if it does
not already exist. It checks path containment and hashes supported files; it
skips unsupported categories. Set `VIZPEX_ASSET_ROOT` to the workspace root to
search the generated inventory. Durations, codec and alpha information are
unprobed; the index does not establish licensing or successful timeline
placement. The regular 30-folder ingest refuses to overwrite this inventory.
