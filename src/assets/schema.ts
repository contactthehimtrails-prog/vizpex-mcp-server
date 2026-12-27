/**
 * Vizpex asset library schema (manifest v2.0) and the 30-leaf-folder layout.
 *
 * The 30 leaf folders are grouped under 12 top-level category folders. Every
 * asset in `assets_manifest.json` belongs to exactly one leaf folder; files in
 * `99_Normalized_Cache` are derived working copies and are never catalogued.
 */

export const ASSET_TOP_FOLDERS = [
  '01_BRoll',
  '02_SFX',
  '03_Music',
  '04_MOGRTs',
  '05_Overlays',
  '06_LUTs',
  '07_Graphics_Icons',
  '08_Textures_Paper',
  '09_Fonts',
  '10_Rendered_Alpha_VFX',
  '11_Premiere_FX_Templates',
  '99_Normalized_Cache',
] as const;

export type AssetTopFolder = (typeof ASSET_TOP_FOLDERS)[number];

export const ASSET_KINDS = [
  'broll',
  'sfx',
  'music',
  'mogrt',
  'overlay',
  'lut',
  'graphic',
  'texture',
  'font',
  'alpha_vfx',
  'fx_template',
  'cache',
] as const;

export type AssetKind = (typeof ASSET_KINDS)[number];

/**
 * The 30 leaf folders (relative to the asset root, always forward slashes).
 * `99_Normalized_Cache` is itself a leaf folder.
 */
export const ASSET_LEAF_FOLDERS = [
  '01_BRoll/broll_people',
  '01_BRoll/broll_city',
  '01_BRoll/broll_nature',
  '01_BRoll/broll_tech',
  '02_SFX/transitions',
  '02_SFX/impacts',
  '02_SFX/whooshes',
  '02_SFX/ui_clicks',
  '02_SFX/ambience',
  '03_Music/trending_beats',
  '03_Music/cinematic',
  '03_Music/lofi_vlog',
  '04_MOGRTs/titles_lower_thirds',
  '04_MOGRTs/social_overlays',
  '04_MOGRTs/subscribe_ctas',
  '05_Overlays/film_grain',
  '05_Overlays/light_leaks',
  '05_Overlays/dust_scratches',
  '06_LUTs/cinematic',
  '06_LUTs/social_pop',
  '07_Graphics_Icons/arrows_annotations',
  '07_Graphics_Icons/emoji_stickers',
  '07_Graphics_Icons/shapes_badges',
  '07_Graphics_Icons/social_ui',
  '08_Textures_Paper/paper_grain',
  '08_Textures_Paper/torn_edges',
  '09_Fonts/font_packs',
  '10_Rendered_Alpha_VFX/alpha_overlays',
  '11_Premiere_FX_Templates/fx_packs',
  '99_Normalized_Cache',
] as const;

export type AssetLeafFolder = (typeof ASSET_LEAF_FOLDERS)[number];

export const ASSET_KIND_BY_TOP: Record<AssetTopFolder, AssetKind> = {
  '01_BRoll': 'broll',
  '02_SFX': 'sfx',
  '03_Music': 'music',
  '04_MOGRTs': 'mogrt',
  '05_Overlays': 'overlay',
  '06_LUTs': 'lut',
  '07_Graphics_Icons': 'graphic',
  '08_Textures_Paper': 'texture',
  '09_Fonts': 'font',
  '10_Rendered_Alpha_VFX': 'alpha_vfx',
  '11_Premiere_FX_Templates': 'fx_template',
  '99_Normalized_Cache': 'cache',
};

export const FOLDER_LABELS: Record<AssetTopFolder, string> = {
  '01_BRoll': 'B-roll footage (people, city, nature, tech)',
  '02_SFX': 'Sound effects (transitions, impacts, whooshes, UI clicks, ambience)',
  '03_Music': 'Music beds (trending beats, cinematic, lo-fi vlog)',
  '04_MOGRTs': 'Motion graphics templates (titles, social overlays, subscribe CTAs)',
  '05_Overlays': 'Footage overlays (film grain, light leaks, dust and scratches)',
  '06_LUTs': 'Color lookup tables (cinematic, social pop)',
  '07_Graphics_Icons': 'Vector graphics and icons (arrows, stickers, badges, social UI)',
  '08_Textures_Paper': 'Paper and analog textures (paper grain, torn edges)',
  '09_Fonts': 'Licensed font packs for titles and captions',
  '10_Rendered_Alpha_VFX': 'Pre-rendered alpha-channel VFX (smoke, fire, particles, glow)',
  '11_Premiere_FX_Templates': 'NLE effect and transition template packs',
  '99_Normalized_Cache': 'Derived normalized proxies and transcodes (generated, safe to delete)',
};

export const ASSET_EXTENSIONS: Record<AssetKind, readonly string[]> = {
  broll: ['mp4', 'mov', 'webm', 'mkv', 'm4v'],
  sfx: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'aiff', 'aif'],
  music: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'aiff', 'aif'],
  mogrt: ['mogrt', 'json', 'zip'],
  overlay: ['mp4', 'mov', 'webm', 'mkv', 'png'],
  lut: ['cube', '3dl', 'look', 'json'],
  graphic: ['svg', 'png', 'webp', 'json', 'gif'],
  texture: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'tif', 'tiff'],
  font: ['ttf', 'otf', 'woff2', 'woff', 'json'],
  alpha_vfx: ['mov', 'webm', 'mkv', 'mp4', 'png', 'zip', 'json'],
  fx_template: ['zip', 'mogrt', 'prproj', 'json', 'aegraphic', 'aep'],
  cache: ['mp4', 'mov', 'wav', 'json', 'png', 'webm'],
};

export interface AssetAudioMetadata {
  channels: number | null;
  sample_rate: number | null;
  /** Decoded peak level in dBFS (0 = full scale). */
  peak_db?: number | null;
  /**
   * Seconds from the clip start to the absolute amplitude peak. Used to align
   * whooshes, impacts and transition hits to cut points.
   */
  peak_offset_sec?: number | null;
  /** Measured integrated loudness (LUFS) when analysis was requested. */
  loudness_lufs?: number | null;
}

export interface AssetEntry {
  id: string;
  title: string;
  /** Path relative to the asset root, using forward slashes. */
  rel_path: string;
  /** Leaf folder relative to the asset root. */
  folder: AssetLeafFolder | string;
  kind: AssetKind;
  format: string;
  bytes: number;
  sha256: string;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  /** Null means alpha-channel metadata has not been probed. */
  has_alpha: boolean | null;
  audio: AssetAudioMetadata | null;
  tags: string[];
  catalog_id: string | null;
  source: string;
  added_at: string;
  updated_at: string;
}

export interface ManifestCounts {
  total: number;
  by_kind: Record<string, number>;
  by_folder: Record<string, number>;
  total_bytes: number;
  total_duration_sec: number;
}

export interface AssetManifestV2 {
  schema_version: '2.0';
  generated_at: string | null;
  asset_root: string;
  library: string;
  leaf_folder_count: number;
  counts: ManifestCounts;
  entries: AssetEntry[];
  catalog?: {
    catalog_version: string;
    expected_entries: number;
    matched_entries: number;
    missing_catalog_ids: string[];
  };
}

export interface AssetCatalogEntry {
  id: string;
  title: string;
  folder: AssetLeafFolder;
  kind: AssetKind;
  /** Suggested filename (the ingest step matches real files by catalog id, filename or tags). */
  filename: string;
  tags: string[];
  duration_sec: number | null;
  description: string;
  source: string;
  license: string;
  resolution?: string;
  audio_type?: string;
  bpm?: number | null;
  text_fields?: string[];
  /** Suggested peak (transient) offset in seconds for SFX slots; the ingest step measures the real file. */
  peak_offset_sec?: number | null;
}

export interface AssetCatalog {
  schema_version: '1.0';
  name: string;
  description: string;
  leaf_folders: readonly string[];
  entries: AssetCatalogEntry[];
}

export interface ValidationResult<T> {
  valid: boolean;
  errors: string[];
  value?: T;
}

const MANIFEST_KINDS = new Set<string>(ASSET_KINDS);
const LEAF_SET = new Set<string>(ASSET_LEAF_FOLDERS);
const CATALOG_LEAF_SET = new Set<string>(ASSET_LEAF_FOLDERS.filter((f) => f !== '99_Normalized_Cache'));

export function isAssetLeafFolder(value: string): value is AssetLeafFolder {
  return LEAF_SET.has(value);
}

/** Return the leaf folder for a relative asset path, or null when it is not inside a leaf. */
export function leafFolderForPath(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  for (const leaf of ASSET_LEAF_FOLDERS) {
    if (normalized === leaf || normalized.startsWith(`${leaf}/`)) return leaf;
  }
  return null;
}

export function kindForLeafFolder(folder: string): AssetKind | null {
  const top = folder.split('/')[0] ?? '';
  const kind = ASSET_KIND_BY_TOP[top as AssetTopFolder];
  return kind ?? null;
}

export function topFolderOf(folder: string): string {
  return folder.split('/')[0] ?? folder;
}

export function normalizeRelPath(input: string): string {
  return input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

/** Validate an unknown value against the v2.0 manifest schema. */
export function validateManifest(input: unknown): ValidationResult<AssetManifestV2> {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { valid: false, errors: ['Manifest must be a JSON object.'] };
  }
  if (input.schema_version !== '2.0') {
    errors.push(`schema_version must be "2.0" (received ${JSON.stringify(input.schema_version)}).`);
  }
  if (typeof input.asset_root !== 'string') errors.push('asset_root must be a string.');
  if (typeof input.library !== 'string') errors.push('library must be a string.');
  if (input.leaf_folder_count !== ASSET_LEAF_FOLDERS.length) {
    errors.push(`leaf_folder_count must equal ${ASSET_LEAF_FOLDERS.length}.`);
  }
  if (!Array.isArray(input.entries)) {
    errors.push('entries must be an array.');
    return { valid: false, errors };
  }
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  input.entries.forEach((raw, index) => {
    const prefix = `entries[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${prefix} must be an object.`);
      return;
    }
    if (typeof raw.id !== 'string' || raw.id.trim() === '') errors.push(`${prefix}.id must be a non-empty string.`);
    else if (seenIds.has(raw.id)) errors.push(`${prefix}.id "${raw.id}" is duplicated.`);
    else seenIds.add(raw.id);
    if (typeof raw.title !== 'string') errors.push(`${prefix}.title must be a string.`);
    if (typeof raw.rel_path !== 'string' || raw.rel_path.trim() === '') {
      errors.push(`${prefix}.rel_path must be a non-empty string.`);
    } else {
      const path = raw.rel_path.replace(/\\/g, '/');
      const segments = path.split('/');
      if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\0') || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        errors.push(`${prefix}.rel_path must be a safe relative path without traversal segments.`);
      }
      const normalized = normalizeRelPath(raw.rel_path);
      if (seenPaths.has(normalized)) errors.push(`${prefix}.rel_path "${raw.rel_path}" is duplicated.`);
      else seenPaths.add(normalized);
      if (typeof raw.folder === 'string' && !path.startsWith(`${raw.folder}/`)) {
        errors.push(`${prefix}.rel_path must be inside its declared folder.`);
      }
    }
    if (typeof raw.folder !== 'string') errors.push(`${prefix}.folder must be a string.`);
    if (typeof raw.kind !== 'string' || !MANIFEST_KINDS.has(raw.kind)) {
      errors.push(`${prefix}.kind "${String(raw.kind)}" is not a recognized asset kind.`);
    }
    if (typeof raw.format !== 'string') errors.push(`${prefix}.format must be a string.`);
    if (typeof raw.bytes !== 'number' || !Number.isFinite(raw.bytes) || raw.bytes < 0) errors.push(`${prefix}.bytes must be a non-negative number.`);
    if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) errors.push(`${prefix}.sha256 must be a 64-character lowercase hex digest.`);
    if (!isNullableNumber(raw.duration_sec)) errors.push(`${prefix}.duration_sec must be a number or null.`);
    if (!isNullableNumber(raw.width)) errors.push(`${prefix}.width must be a number or null.`);
    if (!isNullableNumber(raw.height)) errors.push(`${prefix}.height must be a number or null.`);
    if (!isNullableNumber(raw.fps)) errors.push(`${prefix}.fps must be a number or null.`);
    if (raw.has_alpha !== null && typeof raw.has_alpha !== 'boolean') errors.push(`${prefix}.has_alpha must be a boolean or null.`);
    if (!isStringArray(raw.tags)) errors.push(`${prefix}.tags must be an array of strings.`);
    if (raw.catalog_id !== null && typeof raw.catalog_id !== 'string') errors.push(`${prefix}.catalog_id must be a string or null.`);
    if (typeof raw.source !== 'string') errors.push(`${prefix}.source must be a string.`);
    if (typeof raw.added_at !== 'string') errors.push(`${prefix}.added_at must be an ISO timestamp string.`);
    if (typeof raw.updated_at !== 'string') errors.push(`${prefix}.updated_at must be an ISO timestamp string.`);
    if (raw.audio !== null) {
      if (!isRecord(raw.audio)) {
        errors.push(`${prefix}.audio must be an object or null.`);
      } else {
        if (!isNullableNumber(raw.audio.channels)) errors.push(`${prefix}.audio.channels must be a number or null.`);
        if (!isNullableNumber(raw.audio.sample_rate)) errors.push(`${prefix}.audio.sample_rate must be a number or null.`);
        for (const key of ['peak_db', 'peak_offset_sec', 'loudness_lufs'] as const) {
          if (raw.audio[key] !== undefined && !isNullableNumber(raw.audio[key])) {
            errors.push(`${prefix}.audio.${key} must be a number or null.`);
          }
        }
      }
    }
  });
  if (!isRecord(input.counts)) {
    errors.push('counts must be an object.');
  } else {
    if (typeof input.counts.total !== 'number') errors.push('counts.total must be a number.');
    if (!isRecord(input.counts.by_kind)) errors.push('counts.by_kind must be an object.');
    if (!isRecord(input.counts.by_folder)) errors.push('counts.by_folder must be an object.');
  }
  return errors.length === 0 ? { valid: true, errors, value: input as unknown as AssetManifestV2 } : { valid: false, errors };
}

/** Validate the starter catalog (97 entries across 29 content leaves; cache is excluded). */
export function validateCatalog(input: unknown): ValidationResult<AssetCatalog> {
  const errors: string[] = [];
  if (!isRecord(input)) return { valid: false, errors: ['Catalog must be a JSON object.'] };
  if (input.schema_version !== '1.0') errors.push('Catalog schema_version must be "1.0".');
  if (!Array.isArray(input.entries)) {
    errors.push('Catalog entries must be an array.');
    return { valid: false, errors };
  }
  const seen = new Set<string>();
  input.entries.forEach((raw, index) => {
    const prefix = `entries[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${prefix} must be an object.`);
      return;
    }
    if (typeof raw.id !== 'string' || raw.id === '') errors.push(`${prefix}.id is required.`);
    else if (seen.has(raw.id)) errors.push(`${prefix}.id "${raw.id}" is duplicated.`);
    else seen.add(raw.id);
    if (typeof raw.folder !== 'string' || !CATALOG_LEAF_SET.has(raw.folder)) {
      errors.push(`${prefix}.folder "${String(raw.folder)}" is not a content leaf folder.`);
    }
    if (typeof raw.kind !== 'string' || !MANIFEST_KINDS.has(raw.kind)) errors.push(`${prefix}.kind is invalid.`);
    if (typeof raw.title !== 'string' || raw.title === '') errors.push(`${prefix}.title is required.`);
    if (!isStringArray(raw.tags)) errors.push(`${prefix}.tags must be an array of strings.`);
    if (!isNullableNumber(raw.duration_sec)) errors.push(`${prefix}.duration_sec must be a number or null.`);
    if (raw.peak_offset_sec !== undefined && !isNullableNumber(raw.peak_offset_sec)) {
      errors.push(`${prefix}.peak_offset_sec must be a number or null when present.`);
    }
    if (typeof raw.peak_offset_sec === 'number' && raw.peak_offset_sec < 0) {
      errors.push(`${prefix}.peak_offset_sec must not be negative.`);
    }
  });
  const kindMismatch = Array.isArray(input.entries)
    ? (input.entries as Array<Record<string, unknown>>).filter((e) => {
        if (typeof e.folder !== 'string' || typeof e.kind !== 'string') return false;
        const expected = kindForLeafFolder(e.folder);
        return expected !== null && expected !== e.kind;
      }).length
    : 0;
  if (kindMismatch > 0) errors.push(`${kindMismatch} catalog entries use a kind that does not match their folder.`);
  return errors.length === 0 ? { valid: true, errors, value: input as unknown as AssetCatalog } : { valid: false, errors };
}

export function emptyManifest(assetRoot: string): AssetManifestV2 {
  return {
    schema_version: '2.0',
    generated_at: null,
    asset_root: assetRoot,
    library: 'vizpex-asset-library',
    leaf_folder_count: ASSET_LEAF_FOLDERS.length,
    counts: { total: 0, by_kind: {}, by_folder: {}, total_bytes: 0, total_duration_sec: 0 },
    entries: [],
  };
}

export function computeManifestCounts(entries: AssetEntry[]): ManifestCounts {
  const byKind: Record<string, number> = {};
  const byFolder: Record<string, number> = {};
  let totalBytes = 0;
  let totalDuration = 0;
  for (const entry of entries) {
    byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1;
    byFolder[entry.folder] = (byFolder[entry.folder] ?? 0) + 1;
    totalBytes += entry.bytes;
    if (entry.duration_sec) totalDuration += entry.duration_sec;
  }
  return {
    total: entries.length,
    by_kind: byKind,
    by_folder: byFolder,
    total_bytes: totalBytes,
    total_duration_sec: Math.round(totalDuration * 1000) / 1000,
  };
}
