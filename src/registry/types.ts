import type { EditorAdapter, EditorPatch } from '../adapter/types.js';
import type { CapabilityProfile, VizpexConfig } from '../config.js';
import type { FFmpegRunner } from '../media/ffmpeg-runner.js';
import type { AssetLibrary } from '../assets/manifest.js';
import type { AssetCatalog } from '../assets/schema.js';
import type { RecoveryManager } from '../safety/recovery.js';
import type { RefCloneManager } from '../workflows/refclone.js';
import type { ToolResult } from '../util/result.js';
import type { JsonSchema } from './json-schema.js';
import type { PremierePreviewSession } from '../adapter/premiere-preview-session.js';

export type ToolSideEffect = 'none' | 'filesystem' | 'project';

/** Runtime context handed to every registry tool handler by the gateway. */
export interface ToolContext {
  adapter: EditorAdapter;
  config: VizpexConfig;
  ffmpeg: FFmpegRunner;
  recovery: RecoveryManager;
  refclone: RefCloneManager;
  registry: RegistryLike;
  /** Load the asset library (manifest v2.0 + starter catalog) from the configured asset root. */
  loadAssetLibrary: () => Promise<AssetLibrary>;
  getAssetCatalog: () => Promise<AssetCatalog | null>;
  getPremierePreviewSession: () => PremierePreviewSession;
  /** Validated expected revision for project-mutating tools. */
  expectedRevision?: number;
  idempotencyKey: string;
  toolName: string;
  profile: CapabilityProfile;
}

export type ToolHandler = (args: Record<string, any>, ctx: ToolContext) => Promise<ToolResult>;

export interface ToolDefinition {
  /** Fully qualified name, always `vizpex.<domain>.<action>`. */
  name: string;
  domain: string;
  title: string;
  summary: string;
  description: string;
  profile: CapabilityProfile;
  side_effect: ToolSideEffect;
  category: string;
  tags: string[];
  input_schema: JsonSchema;
  handler: ToolHandler;
  estimated_seconds?: number;
  hidden?: boolean;
}

export interface ToolSummary {
  name: string;
  title: string;
  summary: string;
  domain: string;
  category: string;
  profile: CapabilityProfile;
  side_effect: ToolSideEffect;
  tags: string[];
  required_args: string[];
  optional_args: string[];
  estimated_seconds?: number;
  input_schema?: JsonSchema;
}

export interface ToolSearchQuery {
  query?: string;
  domain?: string;
  category?: string;
  profile?: CapabilityProfile;
  side_effect?: ToolSideEffect;
  limit?: number;
  include_schema?: boolean;
  include_hidden?: boolean;
}

export interface ToolSearchResult {
  ok: true;
  query: string;
  total: number;
  returned: number;
  tools: ToolSummary[];
  domains: string[];
  hint?: string;
}

/** Registry-like interface accepted by the gateway (lets tests wrap or filter it). */
export interface RegistryLike {
  get(name: string): ToolDefinition | undefined;
  resolve?(nameOrAlias: string): ToolDefinition | undefined;
  has(name: string): boolean;
  list(): ToolDefinition[];
  search(query?: ToolSearchQuery): ToolSearchResult;
  counts(): RegistryCounts;
  domainListing?(): Array<{ domain: string; count: number; example_tools: string[] }>;
}

export interface RegistryCounts {
  total: number;
  searchable: number;
  always_on_excluded: number;
  by_profile: Record<CapabilityProfile, number>;
  by_domain: Record<string, number>;
  by_side_effect: Record<ToolSideEffect, number>;
  by_category: Record<string, number>;
}

export type PatchDraft = EditorPatch;
