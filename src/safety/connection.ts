import type { AdapterHealth, EditorAdapter } from '../adapter/types.js';
import type { VizpexConfig } from '../config.js';
import { checkFFmpegAvailability, type FFmpegAvailability } from '../media/ffmpeg-runner.js';
import { runProcess } from '../media/process.js';

export interface VerifyConnectionResult {
  ok: boolean;
  ready: boolean;
  server: {
    name: string;
    version: string;
    profile: string;
    adapter: string;
    always_on_tools: string[];
  };
  editor: {
    connected: boolean;
    /** Whether the adapter is a simulated local project store, not a live editor. */
    simulated: boolean;
    backend: string;
    project_id: string | null;
    project_name: string | null;
    revision: number | null;
    detail?: string;
  };
  media: {
    ffmpeg: FFmpegAvailability;
  };
  python: {
    available: boolean;
    path: string;
    version: string | null;
    error?: string;
  };
  recovery: {
    blocked: boolean;
    pending_count: number;
  };
  warnings: string[];
  next: string[];
}

export const ALWAYS_ON_TOOL_NAMES = [
  'vizpex.verify_connection',
  'vizpex.get_state_snapshot',
  'vizpex.audit_timeline',
  'vizpex.search_tools',
  'vizpex.invoke_tool',
] as const;

/**
 * Verify the local stack end to end: editor adapter, project graph, FFmpeg and
 * Python. This is the first call every client should make.
 */
export async function verifyConnection(
  adapter: EditorAdapter,
  config: VizpexConfig,
  extras: { recovery?: { blocked: boolean; pending_count: number } } = {},
): Promise<VerifyConnectionResult> {
  const warnings: string[] = [];
  const next: string[] = [];

  const healthPromise: Promise<AdapterHealth> = adapter.health
    ? adapter.health().catch((error: unknown) => ({ ok: false, backend: adapter.kind ?? 'adapter', detail: error instanceof Error ? error.message : String(error) }))
    : Promise.resolve({ ok: true, backend: adapter.kind ?? 'adapter' });
  const [health, graphResult, ffmpeg] = await Promise.all([
    healthPromise,
    adapter.getProjectGraph().then(
      (graph) => ({ ok: true as const, graph }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    checkFFmpegAvailability(config.ffmpegPath, config.ffprobePath).catch((error: unknown) => ({
      ok: false,
      ffmpeg: { available: false, path: config.ffmpegPath, error: error instanceof Error ? error.message : String(error) },
      ffprobe: { available: false, path: config.ffprobePath, error: error instanceof Error ? error.message : String(error) },
    })),
  ]);

  let python: VerifyConnectionResult['python'] = { available: false, path: config.pythonPath, version: null };
  try {
    const result = await runProcess(config.pythonPath, ['--version'], { timeoutMs: 4_000 });
    python = { available: true, path: config.pythonPath, version: (result.stdout || result.stderr).trim() };
  } catch (error) {
    python = { available: false, path: config.pythonPath, version: null, error: error instanceof Error ? error.message : String(error) };
  }

  const editorOk = health.ok && graphResult.ok;
  const simulated = adapter.kind === 'local';
  if (simulated) {
    warnings.push('The local adapter is a simulated file-backed project, not a connection to Premiere Pro or another live editor.');
    next.push('Connect a verified editor bridge before attempting to edit a real Premiere project.');
  }
  if (!graphResult.ok) {
    warnings.push(`Editor adapter could not return a project graph: ${graphResult.error instanceof Error ? graphResult.error.message : String(graphResult.error)}`);
  }
  if (!ffmpeg.ok) {
    warnings.push('FFmpeg/ffprobe not found. Install FFmpeg or set VIZPEX_FFMPEG and VIZPEX_FFPROBE for media tools to work.');
  }
  if (!python.available) {
    warnings.push(`Python interpreter "${config.pythonPath}" is not available. Set VIZPEX_PYTHON to enable analysis, captions and asset scripts.`);
  }
  if (extras.recovery?.blocked) {
    warnings.push(`${extras.recovery.pending_count} recovery record(s) are awaiting acknowledgement. Project mutations are blocked until the operator acknowledges them.`);
    next.push('Read vizpex://project/state, inspect the host, then call vizpex.recovery.acknowledge with the recovery token.');
  }
  if (!graphResult.ok || simulated) {
    next.push('Check VIZPEX_ADAPTER and (for bridge mode) that the local editor bridge is running.');
  } else {
    next.push('Call vizpex.get_state_snapshot to read the active sequence and revision.');
    next.push('Call vizpex.search_tools to discover domain tools, then vizpex.invoke_tool with expected_revision.');
  }

  const graph = graphResult.ok ? graphResult.graph : null;
  return {
    ok: editorOk && !simulated,
    ready: editorOk && ffmpeg.ok && !simulated,
    server: {
      name: '@vizpex/mcp-server',
      version: config.version,
      profile: config.profile,
      adapter: config.adapter,
      always_on_tools: [...ALWAYS_ON_TOOL_NAMES],
    },
    editor: {
      connected: editorOk && !simulated,
      simulated,
      backend: health.backend ?? config.adapter,
      project_id: graph?.project_id ?? null,
      project_name: graph?.name ?? null,
      revision: graph?.revision ?? null,
      ...(health.detail ? { detail: health.detail } : !editorOk && !graphResult.ok ? { detail: graphResult.error instanceof Error ? graphResult.error.message : String(graphResult.error) } : {}),
    },
    media: { ffmpeg },
    python,
    recovery: {
      blocked: extras.recovery?.blocked ?? false,
      pending_count: extras.recovery?.pending_count ?? 0,
    },
    warnings,
    next,
  };
}
