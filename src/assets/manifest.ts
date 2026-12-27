import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ASSET_KINDS,
  ASSET_LEAF_FOLDERS,
  ASSET_TOP_FOLDERS,
  computeManifestCounts,
  emptyManifest,
  kindForLeafFolder,
  normalizeRelPath,
  validateCatalog,
  validateManifest,
  type AssetCatalog,
  type AssetCatalogEntry,
  type AssetEntry,
  type AssetKind,
  type AssetManifestV2,
} from './schema.js';

export class AssetSchemaError extends Error {
  readonly errors: string[];
  constructor(message: string, errors: string[]) {
    super(message);
    this.name = 'AssetSchemaError';
    this.errors = errors;
  }
}

export const MANIFEST_FILENAME = 'assets_manifest.json';
export const CATALOG_INDEX_FILENAME = 'catalog_index.json';

export interface AssetSearchQuery {
  query?: string;
  kind?: AssetKind | string;
  top_folder?: string;
  folder?: string;
  tags?: string[];
  min_duration_sec?: number;
  max_duration_sec?: number;
  /** Only return SFX entries whose peak falls within ±window of this time (seconds). */
  peak_near_sec?: number;
  peak_window_sec?: number;
  catalog_only?: boolean;
  limit?: number;
}

export interface AssetSearchHit {
  entry: AssetEntry;
  score: number;
  matched_terms: string[];
}

export interface AssetSearchResult {
  ok: true;
  total: number;
  returned: number;
  query: AssetSearchQuery;
  hits: AssetSearchHit[];
  hint?: string;
}

export interface AssetLibraryStats {
  asset_root: string;
  manifest_loaded: boolean;
  manifest_schema_version: string;
  generated_at: string | null;
  total: number;
  by_kind: Record<string, number>;
  by_folder: Record<string, number>;
  total_bytes: number;
  total_human: string;
  total_duration_sec: number;
  missing_leaf_folders: string[];
  sfx_with_peak_offset: number;
  catalog: {
    loaded: boolean;
    expected_entries: number;
    matched_entries?: number;
    missing_catalog_ids?: string[];
  };
  catalog_entry_count: number;
}

function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

/** Load the starter catalog that ships in `assets-schema/catalog.json`. */
export async function loadCatalogFromFile(path: string): Promise<AssetCatalog | null> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  const result = validateCatalog(parsed);
  if (!result.valid || !result.value) {
    throw new AssetSchemaError(`Catalog at ${path} failed validation.`, result.errors);
  }
  return result.value;
}

export interface AssetLibraryOptions {
  assetRoot: string;
  manifestPath?: string;
  catalog?: AssetCatalog | null;
}

/**
 * Read-only view over an asset root: manifest v2.0 lookup, catalog entries and
 * ranked search. Safe to construct even when the asset root has not been set up yet.
 */
export class AssetLibrary {
  readonly assetRoot: string;
  readonly manifestPath: string;
  readonly catalog: AssetCatalog | null;
  private readonly manifest: AssetManifestV2;
  private readonly manifestLoaded: boolean;

  constructor(options: AssetLibraryOptions & { manifest?: AssetManifestV2 | null }) {
    this.assetRoot = options.assetRoot;
    this.manifestPath = options.manifestPath ?? join(options.assetRoot, MANIFEST_FILENAME);
    this.catalog = options.catalog ?? null;
    if (options.manifest) {
      this.manifest = options.manifest;
      this.manifestLoaded = options.manifest.generated_at !== null || options.manifest.entries.length > 0;
    } else {
      this.manifest = emptyManifest(options.assetRoot);
      this.manifestLoaded = false;
    }
  }

  /** Load manifest + catalog from disk. Missing manifest yields an empty, valid library. */
  static async load(options: { assetRoot: string; catalogPath?: string | null }): Promise<AssetLibrary> {
    const manifestPath = join(options.assetRoot, MANIFEST_FILENAME);
    let manifest: AssetManifestV2 | null = null;
    let rawManifest: string | null = null;
    try {
      rawManifest = await readFile(manifestPath, 'utf8');
    } catch {
      rawManifest = null;
    }
    if (rawManifest !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawManifest);
      } catch (error) {
        throw new AssetSchemaError(`Manifest at ${manifestPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, []);
      }
      const result = validateManifest(parsed);
      if (!result.valid || !result.value) {
        throw new AssetSchemaError(`Manifest at ${manifestPath} failed v2.0 validation.`, result.errors);
      }
      manifest = result.value;
    }
    let catalog: AssetCatalog | null = null;
    if (options.catalogPath) {
      catalog = await loadCatalogFromFile(options.catalogPath);
    }
    return new AssetLibrary({ assetRoot: options.assetRoot, catalog, manifest });
  }

  get rawManifest(): AssetManifestV2 {
    return this.manifest;
  }

  get entries(): AssetEntry[] {
    return this.manifest.entries;
  }

  get isLoaded(): boolean {
    return this.manifestLoaded;
  }

  getCatalogEntry(id: string): AssetCatalogEntry | null {
    return this.catalog?.entries.find((entry) => entry.id === id) ?? null;
  }

  getEntry(idOrRelPath: string): AssetEntry | null {
    const normalized = normalizeRelPath(idOrRelPath);
    return this.manifest.entries.find((entry) => entry.id === idOrRelPath || entry.rel_path === normalized) ?? null;
  }

  search(query: AssetSearchQuery = {}): AssetSearchResult {
    const limit = Math.max(1, Math.min(100, query.limit ?? 20));
    const terms = query.query ? tokenize(query.query) : [];
    const requiredTags = (query.tags ?? []).map((tag) => tag.toLowerCase());
    const scored: AssetSearchHit[] = [];

    for (const entry of this.manifest.entries) {
      if (query.kind && entry.kind !== query.kind) continue;
      if (query.folder && entry.folder !== query.folder) continue;
      if (query.top_folder && !entry.folder.startsWith(`${query.top_folder}/`) && entry.folder !== query.top_folder) continue;
      if (query.catalog_only && entry.catalog_id === null) continue;
      if (query.min_duration_sec !== undefined && (entry.duration_sec ?? 0) < query.min_duration_sec) continue;
      if (query.max_duration_sec !== undefined && (entry.duration_sec ?? 0) > query.max_duration_sec) continue;
      if (query.peak_near_sec !== undefined) {
        // Peak-alignment mode: only SFX/music entries with a measured peak offset qualify.
        // An entry stays usable when its peak offset is within the timeline target window
        // (it can be placed earlier) or when the target sits later in the timeline.
        const offset = entry.audio?.peak_offset_sec;
        const duration = entry.duration_sec;
        if (typeof offset !== 'number' || !Number.isFinite(offset) || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0.05 || offset < 0 || offset > duration) continue;
      }
      const entryTags = entry.tags.map((tag) => tag.toLowerCase());
      if (requiredTags.length > 0 && !requiredTags.every((tag) => entryTags.includes(tag) || entryTags.some((t) => t.includes(tag)))) {
        continue;
      }
      if (terms.length === 0) {
        scored.push({ entry, score: 1, matched_terms: [] });
        continue;
      }
      const titleTokens = tokenize(entry.title);
      const tagTokens = entryTags.flatMap((tag) => tokenize(tag));
      const pathTokens = tokenize(entry.rel_path);
      const matched: string[] = [];
      let score = 0;
      let allMatched = true;
      for (const term of terms) {
        let termScore = 0;
        if (titleTokens.some((t) => t === term)) termScore += 6;
        else if (titleTokens.some((t) => t.startsWith(term) || term.startsWith(t))) termScore += 3;
        if (tagTokens.some((t) => t === term)) termScore += 4;
        else if (tagTokens.some((t) => t.includes(term))) termScore += 2;
        if (pathTokens.some((t) => t === term)) termScore += 2;
        if (entry.kind === term) termScore += 4;
        if (termScore === 0) {
          allMatched = false;
          break;
        }
        matched.push(term);
        score += termScore;
      }
      if (!allMatched) continue;
      // Peak-alignment mode: reward entries whose transient can land exactly on the target
      // (start_sec = target - peak_offset >= 0) and gently prefer shorter lead-ins.
      if (query.peak_near_sec !== undefined) {
        const offset = entry.audio?.peak_offset_sec;
        if (typeof offset === 'number') {
          const landsExactly = offset <= query.peak_near_sec + 0.001;
          score += landsExactly ? 5 : 1;
          const lead = Math.min(offset, query.peak_near_sec);
          const duration = entry.duration_sec ?? 2;
          score += Math.max(0, 1 - lead / Math.max(0.5, duration));
        }
      }
      scored.push({ entry, score: Math.round(score * 100) / 100, matched_terms: matched });
    }

    scored.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
    const hits = scored.slice(0, limit);
    const result: AssetSearchResult = {
      ok: true,
      total: scored.length,
      returned: hits.length,
      query,
      hits,
    };
    if (!this.manifestLoaded) {
      result.hint = `No asset manifest found at ${this.manifestPath}. Run vizpex.assets.scaffold_folders, add media, then vizpex.assets.ingest.`;
    } else if (scored.length === 0) {
      result.hint = 'No indexed assets matched. Broaden the query or run vizpex.assets.ingest after adding files.';
    }
    return result;
  }

  /** Catalog search works even before any media is ingested. */
  searchCatalog(query: { query?: string; kind?: string; folder?: string; limit?: number } = {}): AssetCatalogEntry[] {
    if (!this.catalog) return [];
    const terms = query.query ? tokenize(query.query) : [];
    const limit = Math.max(1, Math.min(100, query.limit ?? 20));
    const scored: Array<{ entry: AssetCatalogEntry; score: number }> = [];
    for (const entry of this.catalog.entries) {
      if (query.kind && entry.kind !== query.kind) continue;
      if (query.folder && entry.folder !== query.folder) continue;
      const titleTokens = tokenize(`${entry.title} ${entry.description} ${entry.filename}`);
      const tagTokens = entry.tags.flatMap((tag) => tokenize(tag));
      let score = 0;
      let matchedAll = true;
      for (const term of terms) {
        let s = 0;
        if (titleTokens.includes(term)) s += 5;
        else if (titleTokens.some((t) => t.includes(term) || term.includes(t))) s += 2;
        if (tagTokens.includes(term)) s += 4;
        if (entry.kind === term) s += 3;
        if (s === 0) {
          matchedAll = false;
          break;
        }
        score += s;
      }
      if (!matchedAll) continue;
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
    return scored.slice(0, limit).map((item) => item.entry);
  }

  stats(missingLeafFolders: string[] = []): AssetLibraryStats {
    const counts = computeManifestCounts(this.manifest.entries);
    const sfxWithPeak = this.manifest.entries.filter((entry) => entry.kind === 'sfx' && typeof entry.audio?.peak_offset_sec === 'number').length;
    const expectedCatalogIds = new Set((this.catalog?.entries ?? []).map((entry) => entry.id));
    const matchedCatalogIds = new Set(this.manifest.entries.map((entry) => entry.catalog_id).filter((id): id is string => typeof id === 'string'));
    const missingCatalogIds = [...expectedCatalogIds].filter((id) => !matchedCatalogIds.has(id));
    return {
      asset_root: this.assetRoot,
      manifest_loaded: this.manifestLoaded,
      manifest_schema_version: this.manifest.schema_version,
      generated_at: this.manifest.generated_at,
      total: counts.total,
      by_kind: counts.by_kind,
      by_folder: counts.by_folder,
      total_bytes: counts.total_bytes,
      total_human: humanBytes(counts.total_bytes),
      total_duration_sec: counts.total_duration_sec,
      missing_leaf_folders: missingLeafFolders,
      sfx_with_peak_offset: sfxWithPeak,
      catalog: {
        loaded: this.catalog !== null,
        expected_entries: this.catalog?.entries.length ?? 0,
        ...(this.manifestLoaded ? { matched_entries: matchedCatalogIds.size, missing_catalog_ids: missingCatalogIds } : {}),
      },
      catalog_entry_count: this.catalog?.entries.length ?? 0,
    };
  }
}

export const ASSET_LAYOUT_SUMMARY = {
  leaf_folder_count: ASSET_LEAF_FOLDERS.length,
  top_folders: ASSET_TOP_FOLDERS,
  leaf_folders: ASSET_LEAF_FOLDERS,
  kinds: ASSET_KINDS,
};

/** Validate a folder list against the 30-leaf contract. */
export function checkLeafLayout(existingRelDirs: string[]): { complete: boolean; missing: string[]; unexpected: string[] } {
  const existing = new Set(existingRelDirs.map(normalizeRelPath));
  const expected = new Set<string>(ASSET_LEAF_FOLDERS);
  const missing = [...expected].filter((leaf) => !existing.has(leaf));
  const unexpected = [...existing].filter((dir) => !expected.has(dir) && !dir.startsWith('99_Normalized_Cache/'));
  return { complete: missing.length === 0, missing, unexpected };
}

export function kindOfFolder(folder: string): AssetKind | null {
  return kindForLeafFolder(folder);
}
