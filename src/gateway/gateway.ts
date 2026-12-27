import { join } from 'node:path';
import { createEditorAdapter } from '../adapter/index.js';
import { PremierePreviewSession } from '../adapter/premiere-preview-session.js';
import type { EditorAdapter } from '../adapter/types.js';
import { AssetLibrary, loadCatalogFromFile } from '../assets/manifest.js';
import type { AssetCatalog } from '../assets/schema.js';
import { PROFILE_RANK, type CapabilityProfile, type VizpexConfig } from '../config.js';
import { FFmpegRunner } from '../media/ffmpeg-runner.js';
import { paths } from '../paths.js';
import {
  buildRegistry,
  ToolRegistry,
  type RegistryLike,
  type ToolContext,
  type ToolDefinition,
  type ToolSearchQuery,
  type ToolSearchResult,
} from '../registry/index.js';
import { applySchemaDefaults, validateAgainstSchema } from '../registry/json-schema.js';
import { auditProjectGraph, type AuditOptions, type AuditReport } from '../safety/audit.js';
import { verifyConnection, type VerifyConnectionResult } from '../safety/connection.js';
import { HostRecoveryRequiredError, RecoveryManager } from '../safety/recovery.js';
import { buildStateSnapshot, type StateSnapshot } from '../safety/snapshot.js';
import { sha256Hex } from '../util/fs.js';
import { errorResult, UncertainOutcomeError, VizpexError, type ToolResult } from '../util/result.js';
import { RefCloneManager } from '../workflows/refclone.js';

export interface VizpexGatewayOptions {
  config: VizpexConfig;
  adapter?: EditorAdapter;
  registry?: ToolRegistry;
  recovery?: RecoveryManager;
  refclone?: RefCloneManager;
  ffmpeg?: FFmpegRunner;
}

export interface InvokeToolInput {
  tool: string;
  arguments?: Record<string, unknown>;
  /** Optional client-supplied idempotency key. When omitted a deterministic key is derived from the call. */
  idempotency_key?: string;
  /** Optional requested capability profile. It can only narrow the server profile, never widen it. */
  profile?: CapabilityProfile;
  /** Free-form caller label stored with diagnostics. */
  client?: string;
}

export interface InvokeToolSuccess extends ToolResult {
  ok: true;
  tool: string;
  duration_ms: number;
  post_edit_readback?: Record<string, unknown>;
}

export interface InvokeToolFailure extends ToolResult {
  ok: false;
  code: string;
  message: string;
  tool?: string;
  duration_ms?: number;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function failure(error: unknown, tool: string | undefined, durationMs: number, extra: Record<string, unknown> = {}): InvokeToolFailure {
  const base = errorResult(error, extra);
  return {
    ...base,
    ok: false,
    code: typeof base.code === 'string' ? base.code : 'INTERNAL_ERROR',
    message: typeof base.message === 'string' ? base.message : String(error),
    ...(tool ? { tool } : {}),
    duration_ms: durationMs,
  };
}

function resolveEffectiveProfile(configured: CapabilityProfile, requested: CapabilityProfile | undefined): CapabilityProfile {
  if (!requested) return configured;
  return PROFILE_RANK[requested] < PROFILE_RANK[configured] ? requested : configured;
}

/**
 * Central invocation gateway: resolves registry tools, enforces capability
 * profiles, recovery blocking, optimistic revision guards, JSON-schema
 * validation, idempotency and post-edit readback.
 */
export class VizpexGateway {
  readonly config: VizpexConfig;
  readonly adapter: EditorAdapter;
  readonly registry: ToolRegistry;
  readonly recovery: RecoveryManager;
  readonly refclone: RefCloneManager;
  readonly ffmpeg: FFmpegRunner;
  private readonly configuredProfile: CapabilityProfile;
  private readonly scopedRegistries = new Map<CapabilityProfile, ToolRegistry>();
  private premierePreviewSession: PremierePreviewSession | null = null;

  constructor(options: VizpexGatewayOptions) {
    this.config = options.config;
    this.configuredProfile = options.config.profile;
    this.adapter = options.adapter ?? createEditorAdapter(options.config);
    this.registry = options.registry ?? buildRegistry();
    this.ffmpeg =
      options.ffmpeg ??
      new FFmpegRunner({
        ffmpegPath: options.config.ffmpegPath,
        ffprobePath: options.config.ffprobePath,
        timeoutMs: options.config.ffmpegTimeoutMs,
      });
    this.recovery = options.recovery ?? new RecoveryManager({ filePath: join(options.config.stateDir, 'recovery.json') });
    this.refclone =
      options.refclone ??
      new RefCloneManager({
        stateDir: options.config.stateDir,
        ffmpeg: this.ffmpeg,
        pythonPath: options.config.pythonPath,
        scriptsDir: paths.scripts,
      });
  }

  /** Effective capability profile for a request (a caller may narrow, never widen). */
  effectiveProfile(requested?: CapabilityProfile): CapabilityProfile {
    const narrowed = resolveEffectiveProfile(this.configuredProfile, requested);
    if (narrowed === 'admin' && !this.config.allowAdmin) return 'editor';
    return narrowed;
  }

  private toolAllowedForProfile(tool: Pick<ToolDefinition, 'profile'>, profile: CapabilityProfile): boolean {
    if (PROFILE_RANK[tool.profile] > PROFILE_RANK[profile]) return false;
    if (tool.profile === 'admin' && !this.config.allowAdmin) return false;
    return true;
  }

  /** Lazily built registry view containing only the tools a profile may invoke. */
  private scopedRegistry(profile: CapabilityProfile): ToolRegistry {
    const cached = this.scopedRegistries.get(profile);
    if (cached) return cached;
    const scoped = new ToolRegistry();
    scoped.registerAll(this.registry.list({ includeHidden: true }).filter((tool) => this.toolAllowedForProfile(tool, profile)));
    this.scopedRegistries.set(profile, scoped);
    return scoped;
  }

  /**
   * Search the full domain catalogue (always-on meta tools excluded). Results
   * are scoped to tools the active capability profile can actually invoke, so
   * a readonly server never advertises editor/admin operations.
   */
  searchTools(query: ToolSearchQuery = {}): ToolSearchResult {
    const profile = this.effectiveProfile(query.profile);
    return this.scopedRegistry(profile).search({ ...query, profile: undefined });
  }

  /** Domain directory (counts + example tools) for the tools visible to a profile. */
  domainListing(requested?: CapabilityProfile): Array<{ domain: string; count: number; example_tools: string[] }> {
    return this.scopedRegistry(this.effectiveProfile(requested)).domainListing();
  }

  /** Load the asset library (manifest v2.0 + starter catalog) from disk. */
  async loadAssetLibrary(): Promise<AssetLibrary> {
    return AssetLibrary.load({
      assetRoot: this.config.assetRoot,
      catalogPath: join(paths.assetsSchema, 'catalog.json'),
    });
  }

  /** Load the bundled starter asset catalog. */
  async getAssetCatalog(): Promise<AssetCatalog | null> {
    return loadCatalogFromFile(join(paths.assetsSchema, 'catalog.json'));
  }

  private buildContext(tool: ToolDefinition, effectiveProfile: CapabilityProfile, expectedRevision: number | undefined, idempotencyKey: string): ToolContext {
    const registry: RegistryLike = this.registry;
    return {
      adapter: this.adapter,
      config: { ...this.config, profile: effectiveProfile },
      ffmpeg: this.ffmpeg,
      recovery: this.recovery,
      refclone: this.refclone,
      registry,
      loadAssetLibrary: () => this.loadAssetLibrary(),
      getAssetCatalog: () => this.getAssetCatalog(),
      getPremierePreviewSession: () => {
        if (!this.premierePreviewSession || this.premierePreviewSession.isClosed) this.premierePreviewSession = new PremierePreviewSession();
        return this.premierePreviewSession;
      },
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      idempotencyKey,
      toolName: tool.name,
      profile: effectiveProfile,
    };
  }

  async close(): Promise<void> {
    if (this.premierePreviewSession && !this.premierePreviewSession.isClosed) {
      await this.premierePreviewSession.close();
    }
  }

  /**
   * Closest tool names for a TOOL_NOT_FOUND response. Uses registry search
   * first, then falls back to domain + action-prefix/token similarity so a
   * typo such as `vizpex.clip.add_typo` still suggests `vizpex.clip.add`.
   */
  private suggestToolNames(requested: string, limit = 5): string[] {
    const direct = this.registry.search({ query: requested, limit });
    if (direct.tools.length > 0) return direct.tools.map((item) => item.name);
    const lower = requested.trim().toLowerCase().replace(/^vizpex\./, '');
    const [domain = '', ...rest] = lower.split('.');
    const action = rest.join('.');
    const actionTokens = action.split(/[._]+/).filter(Boolean);
    const scored = this.registry
      .list({ includeHidden: true })
      .map((item) => {
        const itemAction = item.name.split('.').slice(2).join('.');
        let score = 0;
        if (domain && item.domain === domain) score += 20;
        if (action) {
          if (itemAction === action) score += 100;
          else if (itemAction.startsWith(action)) score += 60;
          else if (action.startsWith(itemAction)) score += 50;
          let prefix = 0;
          while (prefix < action.length && prefix < itemAction.length && action[prefix] === itemAction[prefix]) prefix += 1;
          score += prefix * 2;
          const itemTokens = new Set(itemAction.split(/[._]+/).filter(Boolean));
          for (const token of actionTokens) if (itemTokens.has(token)) score += 6;
        } else if (domain && item.domain === domain) {
          score += 1;
        }
        return { name: item.name, score };
      })
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return scored.slice(0, limit).map((candidate) => candidate.name);
  }

  /**
   * Invoke a registry tool by full name (or `domain.action` alias). Never
   * throws: every outcome is a structured ToolResult with `ok` true/false.
   */
  async invokeTool(input: InvokeToolInput): Promise<InvokeToolSuccess | InvokeToolFailure> {
    const startedAt = Date.now();
    const elapsed = () => Date.now() - startedAt;
    const requestedName = typeof input?.tool === 'string' ? input.tool.trim() : '';
    if (requestedName === '') {
      return failure(new VizpexError('INVALID_ARGUMENTS', 'Provide the tool name in the "tool" field, for example "vizpex.clip.add".'), undefined, elapsed());
    }
    const tool = this.registry.resolve ? this.registry.resolve(requestedName) : this.registry.get(requestedName);
    if (!tool) {
      return failure(
        new VizpexError(
          'TOOL_NOT_FOUND',
          `No tool named "${requestedName}". Search with vizpex.search_tools to find the right domain tool.`,
          { details: { requested: requestedName, suggestions: this.suggestToolNames(requestedName) } },
        ),
        requestedName,
        elapsed(),
      );
    }

    const effectiveProfile = resolveEffectiveProfile(this.configuredProfile, input.profile);

    // Capability profile gating (readonly < editor < admin; admin gated by VIZPEX_ALLOW_ADMIN=1).
    if (PROFILE_RANK[tool.profile] > PROFILE_RANK[effectiveProfile] || (tool.profile === 'admin' && !this.config.allowAdmin)) {
      const detail =
        tool.profile === 'admin' && !this.config.allowAdmin
          ? 'Admin tools are locked. Restart the server with VIZPEX_ALLOW_ADMIN=1 and VIZPEX_PROFILE=admin to enable destructive admin operations.'
          : `Tool "${tool.name}" needs the "${tool.profile}" profile, but this session runs with "${effectiveProfile}".`;
      return failure(
        new VizpexError('CAPABILITY_DENIED', detail, {
          details: { tool: tool.name, required_profile: tool.profile, active_profile: effectiveProfile, allow_admin: this.config.allowAdmin },
        }),
        tool.name,
        elapsed(),
      );
    }

    const rawArgs = input.arguments === undefined || input.arguments === null ? {} : input.arguments;
    if (asRecord(rawArgs) === null) {
      return failure(new VizpexError('INVALID_ARGUMENTS', 'The "arguments" field must be a JSON object.'), tool.name, elapsed());
    }
    const argsInput = { ...(rawArgs as Record<string, unknown>) };

    // Recovery guard: block every project mutation while an uncertain outcome awaits acknowledgement.
    if (tool.side_effect === 'project') {
      const recoveryStatus = await this.recovery.status();
      if (recoveryStatus.blocked) {
        const sample = recoveryStatus.pending[0];
        return failure(
          new VizpexError(
            'HOST_RECOVERY_REQUIRED',
            `Project mutations are blocked: ${recoveryStatus.pending_count} uncertain host outcome(s) await acknowledgement. Inspect the project state, then call vizpex.recovery.acknowledge with the recovery token.`,
            {
              details: {
                blocked: true,
                pending_count: recoveryStatus.pending_count,
                pending: recoveryStatus.pending.map((record) => ({
                  token_hint: record.token_hint,
                  operation_id: record.operation_id,
                  tool: record.tool,
                  reason: record.reason,
                  created_at: record.created_at,
                  message: record.message,
                })),
                first_operation_id: sample?.operation_id ?? null,
                next: 'Read vizpex://project/state and vizpex.recovery.status, inspect the editor host, then call vizpex.recovery.acknowledge {"token": "rcv_..."}.',
              },
            },
          ),
          tool.name,
          elapsed(),
          { arguments_hash: sha256Hex(stableStringify(argsInput)) },
        );
      }
    }

    // Optimistic revision guard: every project mutation must carry expected_revision.
    const schema = tool.input_schema;
    const schemaDeclaresRevision = Boolean(schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, 'expected_revision'));
    const rawExpected = argsInput.expected_revision;
    if (tool.side_effect === 'project' && rawExpected === undefined) {
      const current = await this.adapter.getRevision().catch(() => null);
      return failure(
        new VizpexError('EXPECTED_REVISION_REQUIRED', `Tool "${tool.name}" mutates the project and requires expected_revision. Read it from vizpex.get_state_snapshot and retry.`, {
          details: { tool: tool.name, current_revision: current },
        }),
        tool.name,
        elapsed(),
      );
    }
    if (rawExpected !== undefined && (typeof rawExpected !== 'number' || !Number.isInteger(rawExpected) || rawExpected < 1)) {
      return failure(new VizpexError('INVALID_ARGUMENTS', 'expected_revision must be a positive integer revision from vizpex.get_state_snapshot.', { details: { issues: ['arguments.expected_revision must be a positive integer.'] } }), tool.name, elapsed());
    }
    if (rawExpected !== undefined && !schemaDeclaresRevision) {
      return failure(new VizpexError('INVALID_ARGUMENTS', `Tool "${tool.name}" does not accept expected_revision.`, { details: { issues: ['arguments.expected_revision is not a recognized argument.'] } }), tool.name, elapsed());
    }

    // Validate arguments against the tool's JSON schema, then fill defaults.
    const validation = validateAgainstSchema(schema, argsInput);
    if (!validation.valid) {
      return failure(
        new VizpexError('INVALID_ARGUMENTS', `Arguments for "${tool.name}" did not pass schema validation: ${validation.errors[0] ?? 'invalid input'}`, {
          details: { tool: tool.name, issues: validation.errors.slice(0, 20) },
        }),
        tool.name,
        elapsed(),
      );
    }
    const args = asRecord(applySchemaDefaults(schema, argsInput)) ?? argsInput;
    const expectedRevision = typeof args.expected_revision === 'number' ? args.expected_revision : undefined;

    // Deterministic idempotency key: a retried identical call replays instead of double-applying.
    const idempotencyKey = input.idempotency_key?.trim()
      ? input.idempotency_key.trim()
      : `gw_${sha256Hex(`${tool.name}|${stableStringify(args)}`).slice(0, 40)}`;

    const ctx = this.buildContext(tool, effectiveProfile, expectedRevision, idempotencyKey);
    const argumentsHash = sha256Hex(stableStringify(args));

    let rawResult: unknown;
    try {
      rawResult = await tool.handler(args, ctx);
    } catch (error) {
      if (error instanceof HostRecoveryRequiredError) {
        return failure(error, tool.name, elapsed(), {
          details: { ...(error.details ?? {}), already_recorded: true },
        });
      }
      if (error instanceof VizpexError && error.uncertain) {
        return this.handleUncertainOutcome(tool, args, argumentsHash, expectedRevision, error, elapsed());
      }
      if (error instanceof VizpexError) {
        return failure(error, tool.name, elapsed());
      }
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as NodeJS.ErrnoException | null)?.code;
      return failure(
        new VizpexError('TOOL_EXECUTION_FAILED', `Tool "${tool.name}" failed: ${message}`, {
          details: { tool: tool.name, ...(typeof code === 'string' ? { system_code: code } : {}) },
          cause: error,
        }),
        tool.name,
        elapsed(),
      );
    }

    const resultRecord = asRecord(rawResult);
    if (!resultRecord || typeof resultRecord.ok !== 'boolean') {
      return failure(new VizpexError('TOOL_CONTRACT_VIOLATION', `Tool "${tool.name}" returned an invalid result object.`), tool.name, elapsed());
    }

    if (resultRecord.ok !== true) {
      return {
        ...resultRecord,
        ok: false,
        code: typeof resultRecord.code === 'string' ? resultRecord.code : 'TOOL_FAILED',
        message: typeof resultRecord.message === 'string' ? resultRecord.message : `Tool "${tool.name}" reported a failure.`,
        tool: tool.name,
        duration_ms: elapsed(),
      };
    }

    const outcome: InvokeToolSuccess = {
      ...resultRecord,
      ok: true,
      tool: tool.name,
      duration_ms: elapsed(),
    };

    // Mandatory post-edit readback for every project mutation.
    if (tool.side_effect === 'project') {
      if (this.adapter.kind === 'local') {
        outcome.execution_target = 'simulated-project';
        outcome.execution_warning = 'This edit changed only the local simulated project; no Premiere timeline was edited.';
      }
      try {
        const graph = await this.adapter.getProjectGraph();
        const active = graph.sequences.find((seq) => seq.id === graph.active_sequence_id) ?? null;
        const reportedRevision = typeof resultRecord.revision === 'number' ? resultRecord.revision : null;
        const verified = reportedRevision === null || reportedRevision === graph.revision;
        let clipCount = 0;
        if (active) for (const track of active.tracks) clipCount += track.clips.length;
        const readback = {
          verified,
          scope: this.adapter.kind === 'local' ? 'simulated-project' : 'configured-adapter',
          revision: graph.revision,
          reported_revision: reportedRevision,
          project_id: graph.project_id,
          active_sequence_id: graph.active_sequence_id,
          active_sequence_clip_count: clipCount,
          active_sequence_track_count: active?.tracks.length ?? 0,
          active_sequence_duration_sec: active?.duration_sec ?? 0,
          caption_cue_count: graph.caption_tracks.find((track) => track.sequence_id === graph.active_sequence_id)?.cues.length ?? 0,
        };
        outcome.post_edit_readback = readback;
        if (!verified) {
          return {
            ...outcome,
            ok: false,
            code: 'READBACK_MISMATCH',
            message: `Post-edit readback shows revision ${graph.revision} but the tool reported ${reportedRevision}. Re-read state before continuing.`,
            details: { readback },
          };
        }
      } catch (error) {
        return {
          ...outcome,
          ok: false,
          code: 'READBACK_FAILED',
          message: `The edit was applied but post-edit readback failed: ${error instanceof Error ? error.message : String(error)}. Inspect the project state before continuing.`,
        };
      }
    }
    return outcome;
  }

  private async handleUncertainOutcome(
    tool: ToolDefinition,
    args: Record<string, unknown>,
    argumentsHash: string,
    expectedRevision: number | undefined,
    error: UncertainOutcomeError,
    durationMs: number,
  ): Promise<InvokeToolFailure> {
    let lastKnownRevision: number | null = null;
    try {
      lastKnownRevision = await this.adapter.getRevision();
    } catch {
      lastKnownRevision = null;
    }
    const record = await this.recovery.record({
      tool: tool.name,
      reason: 'uncertain_outcome',
      message: `Tool "${tool.name}" may or may not have modified the editor (${error.message}). Inspect the project state before continuing. All project mutations are blocked until this recovery record is acknowledged with vizpex.recovery.acknowledge.`,
      arguments_hash: argumentsHash,
      expected_revision: expectedRevision ?? null,
      last_known_revision: lastKnownRevision,
    });
    const recoveryError = new HostRecoveryRequiredError(record);
    const base = failure(recoveryError, tool.name, durationMs);
    return {
      ...base,
      details: {
        ...(base.details ?? {}),
        uncertain: true,
        last_known_revision: lastKnownRevision,
        next: `Call vizpex.get_state_snapshot, compare against your last known state, then acknowledge with vizpex.recovery.acknowledge {"token": "${record.token}"}.`,
      },
    };
  }

  /** Always-on tool: full state snapshot with registry/recovery context. */
  async getStateSnapshot(options: { includeGraph?: boolean } = {}): Promise<ToolResult> {
    try {
      const [graph, recoveryStatus, counts] = await Promise.all([this.adapter.getProjectGraph(), this.recovery.status(), Promise.resolve(this.registry.counts())]);
      const snapshot = buildStateSnapshot(graph, {
        recovery: recoveryStatus,
        profile: this.configuredProfile,
        defaultPreset: this.config.defaultPreset,
        includeGraph: options.includeGraph === true,
        registry: {
          total: counts.total,
          searchable: counts.searchable,
          by_profile: { ...counts.by_profile },
          domains: Object.keys(counts.by_domain).length,
        },
      });
      return {
        ...snapshot,
        execution_target: this.adapter.kind === 'local' ? 'simulated-project' : 'configured-adapter',
        ...(this.adapter.kind === 'local' ? { execution_warning: 'This snapshot is a simulated project, not the Premiere timeline.' } : {}),
      } as unknown as ToolResult;
    } catch (error) {
      return errorResult(error);
    }
  }

  /** Always-on tool: structural + preset + caption + media-path audit. */
  async auditTimeline(options: AuditOptions = {}): Promise<AuditReport | ToolResult> {
    try {
      const graph = await this.adapter.getProjectGraph();
      return await auditProjectGraph(graph, options);
    } catch (error) {
      return errorResult(error);
    }
  }

  /** Always-on tool: verify the local stack end to end. */
  async verifyConnection(): Promise<VerifyConnectionResult> {
    const recoveryStatus = await this.recovery.status();
    return verifyConnection(this.adapter, { ...this.config, profile: this.configuredProfile }, { recovery: recoveryStatus });
  }

  /** Diagnostic summary for `vizpex-mcp doctor` and tests. */
  describe(): Record<string, unknown> {
    const counts = this.registry.counts();
    return {
      ok: true,
      version: this.config.version,
      profile: this.configuredProfile,
      allow_admin: this.config.allowAdmin,
      adapter: this.config.adapter,
      project_store: this.config.adapter === 'local' ? this.config.projectStore : null,
      bridge_url: this.config.adapter === 'bridge' ? this.config.bridgeUrl : null,
      state_dir: this.config.stateDir,
      asset_root: this.config.assetRoot,
      ffmpeg_path: this.config.ffmpegPath,
      ffprobe_path: this.config.ffprobePath,
      python_path: this.config.pythonPath,
      default_preset: this.config.defaultPreset,
      http: { host: this.config.httpHost, port: this.config.httpPort, public_url: this.config.publicUrl ?? null, oauth_enabled: true },
      registry: { total: counts.total, searchable: counts.searchable, by_profile: counts.by_profile, domains: this.registry.domains() },
    };
  }
}

export function createGateway(config: VizpexConfig, overrides: Partial<VizpexGatewayOptions> = {}): VizpexGateway {
  return new VizpexGateway({ config, ...overrides });
}

export type { StateSnapshot };
