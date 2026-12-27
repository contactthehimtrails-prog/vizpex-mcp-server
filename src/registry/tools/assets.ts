import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { PropertyValue } from '../../adapter/types.js';
import { ASSET_LEAF_FOLDERS, ASSET_TOP_FOLDERS, FOLDER_LABELS, type AssetCatalogEntry } from '../../assets/schema.js';
import { AssetLibrary, checkLeafLayout } from '../../assets/manifest.js';
import { runProcess } from '../../media/process.js';
import { paths, scriptPath } from '../../paths.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolContext, ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse, sequenceById } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

/** Resolve a currently existing asset without allowing a symlink to escape the library. */
async function existingAssetPath(root: string, relPath: string, expectedBytes: number, expectedHash: string): Promise<string> {
  let realRoot: string;
  let realFile: string;
  try {
    realRoot = await realpath(root);
    realFile = await realpath(join(root, relPath));
  } catch {
    throw new VizpexError('ASSET_FILE_MISSING', 'The indexed asset file is missing or unreadable. Re-ingest the asset library.');
  }
  const inside = relative(realRoot, realFile);
  if (!inside || inside === '..' || inside.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(inside)) {
    throw new VizpexError('ASSET_PATH_OUTSIDE_LIBRARY', 'The indexed asset resolves outside the asset library.');
  }
  const info = await stat(realFile);
  if (!info.isFile()) throw new VizpexError('ASSET_FILE_MISSING', 'The indexed asset is not a regular file.');
  if (info.size !== expectedBytes) throw new VizpexError('ASSET_CHANGED', 'The indexed asset changed since ingest. Re-ingest before placing it.');
  if (info.size > 1024 * 1024 * 1024) throw new VizpexError('ASSET_TOO_LARGE', 'The asset exceeds the 1 GiB verification limit.');
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(realFile)) hash.update(chunk as Buffer);
  } catch {
    throw new VizpexError('ASSET_FILE_MISSING', 'The indexed asset could not be read. Re-ingest the asset library.');
  }
  if (hash.digest('hex') !== expectedHash) throw new VizpexError('ASSET_CHANGED', 'The indexed asset changed since ingest. Re-ingest before placing it.');
  return realFile;
}

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const ASSET_KINDS = ['broll', 'sfx', 'music', 'mogrt', 'overlay', 'lut', 'graphic', 'texture', 'font', 'alpha_vfx', 'fx_template', 'cache'] as const;
const STOCK_PROVIDERS = ['pexels', 'pixabay', 'freesound', 'unsplash'] as const;

type StockProvider = (typeof STOCK_PROVIDERS)[number];

function providerEnvVar(provider: StockProvider): string {
  switch (provider) {
    case 'pexels':
      return 'PEXELS_API_KEY';
    case 'pixabay':
      return 'PIXABAY_API_KEY';
    case 'freesound':
      return 'FREESOUND_API_KEY';
    case 'unsplash':
      return 'UNSPLASH_ACCESS_KEY';
  }
}

function providerKey(ctx: ToolContext, provider: StockProvider): string | undefined {
  switch (provider) {
    case 'pexels':
      return ctx.config.providers.pexelsApiKey;
    case 'pixabay':
      return ctx.config.providers.pixabayApiKey;
    case 'freesound':
      return ctx.config.providers.freesoundApiKey;
    case 'unsplash':
      return ctx.config.providers.unsplashAccessKey;
  }
}

async function runPythonJson(ctx: ToolContext, script: string, args: string[], timeoutMs = 120_000, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const result = await runProcess(ctx.config.pythonPath, [scriptPath(script), ...args], {
    timeoutMs,
    maxBufferBytes: 32 * 1024 * 1024,
    env: { ...process.env, ...extraEnv },
  });
  const text = result.stdout.trim();
  if (text === '') throw new VizpexError('SCRIPT_FAILED', `${script} produced no output. stderr: ${result.stderr.slice(0, 500)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const lastJsonLine = [...text.split('\n')].reverse().find((line) => line.trim().startsWith('{'));
    try {
      parsed = JSON.parse(lastJsonLine ?? text);
    } catch (error) {
      throw new VizpexError('SCRIPT_FAILED', `${script} did not return JSON.`, { cause: error, details: { preview: text.slice(0, 400), stderr: result.stderr.slice(0, 400) } });
    }
  }
  const record = parsed as Record<string, unknown>;
  if (record.ok === false) {
    throw new VizpexError(String(record.code ?? 'SCRIPT_FAILED'), String(record.message ?? `${script} failed.`), { details: record.details as Record<string, unknown> | undefined });
  }
  return record;
}

async function assetRootDirs(root: string): Promise<string[]> {
  const dirs: string[] = [];
  let topEntries: string[] = [];
  try {
    topEntries = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return dirs;
  }
  for (const top of topEntries) {
    dirs.push(top);
    try {
      const children = (await readdir(join(root, top), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
      for (const child of children) dirs.push(`${top}/${child}`);
    } catch {
      // Unreadable folder: reported as missing leaf if it should exist.
    }
  }
  return dirs;
}

function catalogEntrySummary(entry: AssetCatalogEntry): Record<string, unknown> {
  return {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    folder: entry.folder,
    filename: entry.filename,
    description: entry.description,
    tags: entry.tags,
    duration_sec: entry.duration_sec ?? null,
    peak_offset_sec: entry.peak_offset_sec ?? null,
    audio_type: entry.audio_type ?? null,
    resolution: entry.resolution ?? null,
    license: entry.license ?? null,
  };
}

export function resolveSfxPlacement(peakOffsetSec: number, targetSec: number, durationSec: number): { start_sec: number; source_in_sec: number; source_out_sec: number; end_sec: number; peak_sec: number } {
  const start = Math.max(0, targetSec - peakOffsetSec);
  const cutHead = Math.max(0, peakOffsetSec - targetSec);
  const sourceIn = Math.min(durationSec, cutHead);
  const playable = Math.max(0.05, Math.min(durationSec - sourceIn, Math.max(0.1, durationSec)));
  return {
    start_sec: Number(start.toFixed(3)),
    source_in_sec: Number(sourceIn.toFixed(3)),
    source_out_sec: Number((sourceIn + playable).toFixed(3)),
    end_sec: Number((start + playable).toFixed(3)),
    peak_sec: Number((start + (peakOffsetSec - sourceIn)).toFixed(3)),
  };
}

const assetsTools: ToolDefinition[] = [
  tool('vizpex.assets.stats', {
    title: 'Asset library statistics',
    summary: 'Report manifest v2.0 coverage, counts by kind and folder, SFX peak-offset coverage, missing leaf folders and starter catalog status.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.library',
    tags: ['assets', 'library', 'stats', 'manifest', 'catalog', 'inspect'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const library = await ctx.loadAssetLibrary();
      const dirs = await assetRootDirs(ctx.config.assetRoot);
      const layout = checkLeafLayout(dirs);
      const stats = library.stats(layout.missing);
      return { ok: true, stats, layout: { complete: layout.complete, leaf_folder_count: ASSET_LEAF_FOLDERS.length, top_folder_count: ASSET_TOP_FOLDERS.length }, asset_root: ctx.config.assetRoot };
    },
  }),

  tool('vizpex.assets.search', {
    title: 'Search the asset library',
    summary: 'Search the local asset manifest (and starter catalog when the manifest is empty) by text, kind, folder, tags, duration and SFX peak alignment.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.library',
    tags: ['assets', 'search', 'library', 'sfx', 'broll', 'music', 'overlay', 'lut', 'mogrt', 'peak'],
    input_schema: obj({
      query: s.str('Free-text query matched against names, descriptions, tags and folders.'),
      kind: s.enum('Asset kind filter.', ASSET_KINDS),
      top_folder: s.enum('Top-level asset folder filter.', ASSET_TOP_FOLDERS),
      folder: s.str('Leaf folder filter (for example 02_SFX_Risers).'),
      tags: s.arr('Tags that must all be present.', s.str('Tag.', { minLength: 1 }), { maxItems: 12 }),
      min_duration_sec: s.num('Minimum duration in seconds.', { min: 0 }),
      max_duration_sec: s.num('Maximum duration in seconds.', { min: 0 }),
      peak_near_sec: s.num('For SFX: prefer hits whose peak lands within ±peak_window_sec of this timeline time.', { min: 0 }),
      peak_window_sec: s.num('Window in seconds for peak_near_sec matching.', { min: 0.05, max: 10, default: 0.5 }),
      catalog_only: s.bool('Search only the starter catalog records.', { default: false }),
      limit: s.int('Maximum hits to return.', { min: 1, max: 100, default: 15 }),
    }),
    handler: async (args, ctx) => {
      const library = await ctx.loadAssetLibrary();
      const result = library.search({
        ...(args.query ? { query: args.query } : {}),
        ...(args.kind ? { kind: args.kind } : {}),
        ...(args.top_folder ? { top_folder: args.top_folder } : {}),
        ...(args.folder ? { folder: args.folder } : {}),
        ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}),
        ...(args.min_duration_sec !== undefined ? { min_duration_sec: args.min_duration_sec } : {}),
        ...(args.max_duration_sec !== undefined ? { max_duration_sec: args.max_duration_sec } : {}),
        ...(args.peak_near_sec !== undefined ? { peak_near_sec: args.peak_near_sec, peak_window_sec: args.peak_window_sec ?? 0.5 } : {}),
        catalog_only: args.catalog_only === true,
        limit: args.limit ?? 15,
      });
      return { ...result, asset_root: library.assetRoot, manifest_loaded: library.isLoaded };
    },
  }),

  tool('vizpex.assets.get', {
    title: 'Get asset entry',
    summary: 'Fetch one manifest entry by id or relative path, including its absolute path under the asset root and catalog metadata when present.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.library',
    tags: ['assets', 'get', 'entry', 'manifest', 'read'],
    input_schema: obj({ id_or_rel_path: s.str('Manifest entry id or rel_path (for example 02_SFX_Risers/riser_01.wav).', { minLength: 1 }) }, ['id_or_rel_path']),
    handler: async (args, ctx) => {
      const library = await ctx.loadAssetLibrary();
      const entry = library.getEntry(args.id_or_rel_path);
      const catalogEntry = library.getCatalogEntry(args.id_or_rel_path) ?? (entry ? library.getCatalogEntry(entry.id) : null);
      if (!entry) {
        return { ok: false, code: 'NOT_FOUND', message: `No manifest entry matches "${args.id_or_rel_path}".`, entry: null, catalog_entry: catalogEntry ? catalogEntrySummary(catalogEntry) : null };
      }
      return {
        ok: true,
        entry,
        absolute_path: join(library.assetRoot, entry.rel_path),
        catalog_entry: catalogEntry ? catalogEntrySummary(catalogEntry) : null,
      };
    },
  }),

  tool('vizpex.assets.list_catalog', {
    title: 'List starter asset catalog',
    summary: 'List the 97-entry bundled starter catalog (stock searches, SFX with known peak offsets, music, overlays, LUTs, MOGRTs) filtered by text, kind or folder.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.catalog',
    tags: ['assets', 'catalog', 'list', 'manifest', 'starter'],
    input_schema: obj({
      query: s.str('Optional text filter.'),
      kind: s.enum('Asset kind filter.', ASSET_KINDS),
      folder: s.str('Leaf folder filter.'),
      limit: s.int('Maximum entries to return.', { min: 1, max: 200, default: 50 }),
      offset: s.int('Offset for pagination.', { min: 0, default: 0 }),
    }),
    handler: async (args, ctx) => {
      const catalog = await ctx.getAssetCatalog();
      if (!catalog) throw new VizpexError('CATALOG_MISSING', 'The starter asset catalog (assets-schema/catalog.json) could not be loaded.');
      let entries = catalog.entries;
      if (args.kind) entries = entries.filter((e) => e.kind === args.kind);
      if (args.folder) entries = entries.filter((e) => e.folder === args.folder);
      if (args.query) {
        const terms = String(args.query).toLowerCase().split(/\s+/).filter((t) => t.length > 0);
        entries = entries.filter((e) => {
          const hay = `${e.id} ${e.title} ${e.filename} ${e.description} ${e.folder} ${e.tags.join(' ')}`.toLowerCase();
          return terms.every((term) => hay.includes(term));
        });
      }
      const offset = args.offset ?? 0;
      const limit = args.limit ?? 50;
      const page = entries.slice(offset, offset + limit);
      return {
        ok: true,
        catalog_version: catalog.schema_version,
        total_entries: catalog.entries.length,
        matched: entries.length,
        offset,
        limit,
        truncated: offset + page.length < entries.length,
        entries: page.map(catalogEntrySummary),
      };
    },
  }),

  tool('vizpex.assets.layout', {
    title: 'Inspect 30-folder asset layout',
    summary: 'Show the canonical top-level and leaf asset folders and verify which exist under the configured asset root.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.library',
    tags: ['assets', 'folders', 'layout', 'library', 'setup', 'inspect'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const dirs = await assetRootDirs(ctx.config.assetRoot);
      const check = checkLeafLayout(dirs);
      return {
        ok: true,
        asset_root: ctx.config.assetRoot,
        complete: check.complete,
        top_folders: ASSET_TOP_FOLDERS.map((folder) => ({ folder, label: FOLDER_LABELS[folder], leaf_folders: ASSET_LEAF_FOLDERS.filter((leaf) => leaf.startsWith(`${folder}/`)) })),
        missing: check.missing,
        unexpected: check.unexpected,
        next: check.complete ? 'Asset layout is complete. Run vizpex.assets.ingest after adding files.' : 'Run vizpex.assets.scaffold_folders to create the missing folders.',
      };
    },
  }),

  tool('vizpex.assets.scaffold_folders', {
    title: 'Create the 30 leaf asset folders',
    summary: 'Run scripts/setup_folders.py to scaffold the canonical 30-folder asset library under the asset root (idempotent, never overwrites files).',
    side_effect: 'filesystem',
    category: 'assets.library',
    tags: ['assets', 'folders', 'setup', 'scaffold', 'library', 'init'],
    input_schema: obj({ root: s.str('Override asset root (defaults to VIZPEX_ASSET_ROOT).'), dry_run: s.bool('Report what would be created without touching disk.', { default: false }) }),
    handler: async (args, ctx) => {
      const root = args.root ?? ctx.config.assetRoot;
      const scriptArgs = ['--root', resolve(root), '--json'];
      if (args.dry_run) scriptArgs.push('--dry-run');
      const result = await runPythonJson(ctx, 'setup_folders.py', scriptArgs, 60_000);
      return { ok: true, ...result, note: 'setup_folders.py reports ok:false only on hard errors; dry runs say dry_run:true.' };
    },
  }),

  tool('vizpex.assets.ingest', {
    title: 'Ingest and index the asset library',
    summary: 'Run scripts/ingest_and_index.py to scan the 30 folders, probe media durations, detect SFX peak offsets, and write assets_manifest.json (v2.0) plus catalog_index.json.',
    side_effect: 'filesystem',
    category: 'assets.library',
    tags: ['assets', 'ingest', 'index', 'manifest', 'scan', 'sfx', 'peak offset'],
    estimated_seconds: 30,
    input_schema: obj({
      root: s.str('Override asset root (defaults to VIZPEX_ASSET_ROOT).'),
      probe_duration: s.bool('Probe media with ffprobe for duration and SFX peak offset.', { default: true }),
      no_peak_detect: s.bool('Skip waveform peak detection (peak_offset_sec falls back to 0.5 × duration).', { default: false }),
    }),
    handler: async (args, ctx) => {
      const root = resolve(args.root ?? ctx.config.assetRoot);
      const scriptArgs = [
        '--root', root,
        '--catalog', join(paths.assetsSchema, 'catalog.json'),
        '--ffmpeg', ctx.config.ffmpegPath,
        '--ffprobe', ctx.config.ffprobePath,
        '--json',
      ];
      if (args.probe_duration === false) scriptArgs.push('--no-probe');
      if (args.no_peak_detect === true) scriptArgs.push('--no-peak-detect');
      const result = await runPythonJson(ctx, 'ingest_and_index.py', scriptArgs, ctx.config.ffmpegTimeoutMs);
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.assets.provider_status', {
    title: 'External stock provider status',
    summary: 'Report which optional external stock providers (Pexels, Pixabay, Freesound, Unsplash) have API keys configured. Keys are never returned.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.stock',
    tags: ['assets', 'stock', 'providers', 'pexels', 'pixabay', 'freesound', 'unsplash', 'status'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const providers = STOCK_PROVIDERS.map((provider) => ({
        provider,
        env_var: providerEnvVar(provider),
        configured: Boolean(providerKey(ctx, provider)),
        kinds: provider === 'freesound' ? ['sfx'] : provider === 'unsplash' ? ['image'] : ['video', 'image'],
      }));
      return {
        ok: true,
        core_offline_ready: true,
        note: 'Every core workflow is local. Stock fetching is optional and only enabled when a provider key is present in the environment.',
        configured_count: providers.filter((p) => p.configured).length,
        providers,
      };
    },
  }),

  tool('vizpex.assets.fetch_stock', {
    title: 'Fetch stock assets from a configured provider',
    summary: 'Download stock video, photos or SFX from an env-gated external provider into the asset library and optionally re-ingest the manifest. Requires the provider API key in the environment.',
    side_effect: 'filesystem',
    category: 'assets.stock',
    tags: ['assets', 'stock', 'fetch', 'download', 'pexels', 'pixabay', 'freesound', 'unsplash'],
    estimated_seconds: 30,
    input_schema: obj(
      {
        provider: s.enum('Stock provider.', STOCK_PROVIDERS),
        query: s.str('Search query.', { minLength: 1, maxLength: 120 }),
        count: s.int('Number of assets to download.', { min: 1, max: 20, default: 3 }),
        kind: s.enum('Asset kind to save as (defaults to the provider default).', ['broll', 'sfx', 'music', 'texture']),
        folder: s.enum('Leaf folder under the asset root (defaults to the provider default).', ASSET_LEAF_FOLDERS),
        min_duration_sec: s.num('Minimum video duration in seconds.', { min: 0 }),
        orientation: s.enum('Preferred orientation for video/photo providers.', ['landscape', 'portrait', 'square']),
        reingest: s.bool('Rebuild the asset manifest after downloading.', { default: true }),
      },
      ['provider', 'query'],
    ),
    handler: async (args, ctx) => {
      const provider = args.provider as StockProvider;
      const key = providerKey(ctx, provider);
      if (!key) {
        throw new VizpexError(
          'PROVIDER_NOT_CONFIGURED',
          `The ${provider} provider is not configured. Set ${providerEnvVar(provider)} in the server environment to enable it (see .env.example). Offline workflows work without any provider.`,
          { details: { provider, env_var: providerEnvVar(provider) } },
        );
      }
      const scriptArgs = [
        '--provider', provider,
        '--query', String(args.query),
        '--count', String(args.count ?? 3),
        '--root', ctx.config.assetRoot,
        '--ffmpeg', ctx.config.ffmpegPath,
        '--ffprobe', ctx.config.ffprobePath,
        '--json',
      ];
      if (args.kind) scriptArgs.push('--kind', String(args.kind));
      if (args.folder) scriptArgs.push('--folder', String(args.folder));
      if (args.min_duration_sec !== undefined) scriptArgs.push('--min-duration', String(args.min_duration_sec));
      if (args.orientation) scriptArgs.push('--orientation', String(args.orientation));
      const result = await runPythonJson(ctx, 'fetch_assets_cli.py', scriptArgs, 10 * 60_000, { [providerEnvVar(provider)]: key, VIZPEX_FFMPEG: ctx.config.ffmpegPath, VIZPEX_FFPROBE: ctx.config.ffprobePath });
      return { ok: true, provider, ...result };
    },
  }),

  tool('vizpex.assets.sfx_align', {
    title: 'Find SFX aligned to a visual beat',
    summary: 'Find sound effects whose peak (transient) can land exactly on a target timeline time. Each hit reports the start_sec needed so peak_offset_sec lands at target_sec.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.sfx',
    tags: ['assets', 'sfx', 'sound', 'peak', 'sync', 'align', 'beat', 'transition', 'whoosh'],
    input_schema: obj(
      {
        target_sec: s.num('Timeline time where the SFX peak should land (seconds).', { min: 0 }),
        query: s.str('Optional description (whoosh, riser, impact, pop, click, ding, glitch).'),
        kind: s.enum('Asset kind (default sfx).', ['sfx', 'music', 'sfx_or_music']),
        window_sec: s.num('How far from the target the source peak may sit and still be trimmed in.', { min: 0.05, max: 10, default: 0.6 }),
        limit: s.int('Maximum candidates.', { min: 1, max: 30, default: 8 }),
      },
      ['target_sec'],
    ),
    handler: async (args, ctx) => {
      const library = await ctx.loadAssetLibrary();
      const result = library.search({
        ...(args.query ? { query: args.query } : {}),
        ...(args.kind === 'music' ? { kind: 'music' } : args.kind === 'sfx_or_music' ? {} : { kind: 'sfx' }),
        peak_near_sec: args.target_sec,
        peak_window_sec: args.window_sec ?? 0.6,
        limit: args.limit ?? 8,
      });
      const hits = result.hits.map((hit) => {
        // Peak-alignment search returns only entries with measured, valid data.
        const duration = hit.entry.duration_sec as number;
        const peakOffset = hit.entry.audio!.peak_offset_sec as number;
        return {
          id: hit.entry.id,
          title: hit.entry.title,
          rel_path: hit.entry.rel_path,
          absolute_path: join(library.assetRoot, hit.entry.rel_path),
          score: hit.score,
          tags: hit.entry.tags,
          duration_sec: duration,
          peak_offset_sec: peakOffset,
          placement: resolveSfxPlacement(peakOffset, args.target_sec, duration),
        };
      });
      // When the manifest is empty, fall back to catalog entries so the caller still gets guidance.
      const catalogFallback = hits.length === 0 && library.catalog
        ? library.catalog.entries
            .filter((e) => e.kind === 'sfx' && e.peak_offset_sec !== undefined)
            .filter((e) => {
              const hay = `${e.title} ${e.filename} ${e.description} ${e.tags.join(' ')}`.toLowerCase();
              return !args.query || String(args.query).toLowerCase().split(/\s+/).some((term) => hay.includes(term));
            })
            .slice(0, args.limit ?? 8)
            .map((e) => {
              const offset = e.peak_offset_sec ?? (e.duration_sec ?? 2) / 2;
              return {
                catalog_id: e.id,
                title: e.title,
                folder: e.folder,
                filename: e.filename,
                duration_sec: e.duration_sec ?? null,
                peak_offset_sec: offset,
                expected_rel_path: `${e.folder}/${e.filename}`,
                expected_start_sec: Number(Math.max(0, args.target_sec - offset).toFixed(3)),
              };
            })
        : [];
      return {
        ok: true,
        target_sec: args.target_sec,
        window_sec: args.window_sec ?? 0.6,
        manifest_loaded: library.isLoaded,
        matched: result.total,
        hits,
        catalog_fallback: catalogFallback,
        next: hits.length > 0 ? 'Call vizpex.assets.sfx_place_aligned with hit.id and target_sec to place it aligned.' : 'Ingest your library (vizpex.assets.ingest) or fetch SFX (vizpex.assets.fetch_stock with freesound).',
      };
    },
  }),

  tool('vizpex.assets.sfx_place_aligned', {
    title: 'Place SFX aligned to a timeline beat',
    summary: 'Add an SFX asset to an audio track so its peak (peak_offset_sec) lands exactly at target_sec, trimming the head when needed.',
    side_effect: 'project',
    category: 'assets.sfx',
    tags: ['assets', 'sfx', 'place', 'align', 'peak', 'sync', 'audio', 'clip'],
    input_schema: obj(
      {
        sfx_id: s.str('Manifest entry id (or rel_path) of the SFX asset.', { minLength: 1 }),
        target_sec: s.num('Timeline time where the SFX peak should land.', { min: 0 }),
        sequence_id: s.str('Target sequence (defaults to active).'),
        track_id: s.str('Target audio track id (defaults to A1/first unlocked audio track).'),
        volume_db: s.num('Clip gain in dB.', { min: -60, max: 24, default: 0 }),
        fade_out_sec: s.num('Clip fade-out in seconds.', { min: 0, max: 10, default: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['sfx_id', 'target_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const library = await ctx.loadAssetLibrary();
      const entry = library.getEntry(args.sfx_id);
      if (!entry) throw new VizpexError('ASSET_NOT_FOUND', `No manifest entry matches "${args.sfx_id}". Run vizpex.assets.ingest or vizpex.assets.search first.`);
      if (entry.kind !== 'sfx' && entry.kind !== 'music') throw new VizpexError('INVALID_ASSET_KIND', `Asset "${entry.id}" is a ${entry.kind} asset; aligned placement needs sfx or music.`);
      if (entry.duration_sec === null || !Number.isFinite(entry.duration_sec) || entry.duration_sec <= 0.05) {
        throw new VizpexError('ASSET_DURATION_UNKNOWN', 'The indexed SFX duration is unavailable. Re-ingest with ffprobe enabled before placing it.');
      }
      const duration = entry.duration_sec;
      const peakOffset = entry.audio?.peak_offset_sec;
      if (peakOffset === null || peakOffset === undefined || !Number.isFinite(peakOffset) || peakOffset < 0 || peakOffset > duration) {
        throw new VizpexError('ASSET_PEAK_UNKNOWN', 'A valid measured SFX peak is unavailable. Re-ingest with peak detection enabled before aligning it.');
      }
      const assetPath = await existingAssetPath(library.assetRoot, entry.rel_path, entry.bytes, entry.sha256);
      const placement = resolveSfxPlacement(peakOffset, args.target_sec, duration);
      const properties: Record<string, PropertyValue> = {
        volume_db: args.volume_db ?? 0,
        fade_in_sec: 0,
        fade_out_sec: args.fade_out_sec ?? 0,
        pan: 0,
      };
      const clipName = `SFX: ${entry.title}`;
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.track_id ? { track_id: args.track_id } : {}),
          clip: {
            name: clipName.slice(0, 120),
            media_path: assetPath,
            media_kind: 'audio',
            start_sec: placement.start_sec,
            end_sec: placement.end_sec,
            source_in_sec: placement.source_in_sec,
            source_out_sec: placement.source_out_sec,
            enabled: true,
            properties,
          },
        },
      ]);
      sequenceById(applied.graph, args.sequence_id);
      const change = applied.patchResult.changes[applied.patchResult.changes.length - 1];
      return appliedResponse(applied, {
        clip_id: change?.target_id ?? null,
        sequence_id: change?.sequence_id ?? null,
        asset_id: entry.id,
        asset_rel_path: entry.rel_path,
        peak_offset_sec: peakOffset,
        target_sec: args.target_sec,
        placement,
        peak_error_ms: Number(((placement.peak_sec - args.target_sec) * 1000).toFixed(1)),
      });
    },
  }),

  tool('vizpex.assets.reload', {
    title: 'Reload asset library metadata',
    summary: 'Re-read assets_manifest.json (v2.0) and the starter catalog from disk and report the refreshed summary counts.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'assets.library',
    tags: ['assets', 'reload', 'manifest', 'catalog', 'refresh'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const catalogPath = join(paths.assetsSchema, 'catalog.json');
      const library = await AssetLibrary.load({ assetRoot: ctx.config.assetRoot, catalogPath });
      const stats = library.stats();
      return { ok: true, asset_root: ctx.config.assetRoot, manifest_loaded: library.isLoaded, manifest_schema_version: stats.manifest_schema_version, total_assets: stats.total, by_kind: stats.by_kind, catalog_entry_count: stats.catalog_entry_count };
    },
  }),
];

export const assetsToolList = assetsTools;
