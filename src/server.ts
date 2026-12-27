import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { CapabilityProfile } from './config.js';
import type { VizpexGateway } from './gateway/gateway.js';
import { registerVizpexPrompts } from './prompts/prompts.js';
import { registerVizpexResources } from './prompts/resources.js';
import { ALWAYS_ON_TOOL_NAMES } from './safety/connection.js';

const SERVER_NAME = 'vizpex-mcp-server';
const SERVER_TITLE = 'Vizpex MCP Server';

function buildInstructions(gateway: VizpexGateway): string {
  const counts = gateway.registry.counts();
  const config = gateway.config;
  return [
    '@vizpex/mcp-server — local-first video editing MCP server for the Vizpex editor.',
    `This server exposes exactly 5 always-on tools: ${ALWAYS_ON_TOOL_NAMES.join(', ')}. All ${counts.searchable} domain tools (project, sequence, track, clip, keyframe, transition, audio, captions, media, assets, presets, workflows, …) are discovered with vizpex.search_tools and executed through vizpex.invoke_tool.`,
    ...(gateway.adapter.kind === 'local'
      ? ['WARNING: The active adapter is a simulated local project. No call to this server edits Premiere Pro. Do not claim otherwise; a verified real editor bridge is required.']
      : ['A configured bridge must be independently verified before claiming an edit reached a specific editor.']),
    '',
    'STANDARD LOOP',
    '1. vizpex.verify_connection — confirm the editor adapter, FFmpeg/ffprobe and Python stack are available.',
    '2. vizpex.get_state_snapshot — read the active sequence, tracks, clips, the project revision and the recovery status.',
    '3. vizpex.search_tools {"query" | "domain", "limit", "include_schema"} — find the right vizpex.<domain>.<action> tool. Never guess a tool name.',
    '4. vizpex.invoke_tool {"tool": "vizpex.<domain>.<action>", "arguments": {...}} — execute it.',
    '5. vizpex.audit_timeline — verify the timeline after edits.',
    '',
    'REVISION SAFETY (mandatory)',
    '- Every project-mutating tool (side_effect "project") requires expected_revision in its arguments. Use the revision from the latest snapshot or edit response.',
    '- Missing expected_revision → EXPECTED_REVISION_REQUIRED (nothing changed). Stale revision → REVISION_CONFLICT (nothing changed); re-read state, replan and retry.',
    '- Successful mutations include post_edit_readback (fresh project graph read) and the new revision. Chain edits with that revision.',
    '- Retries: pass the same idempotency_key (or the same arguments, which derive a deterministic key) so an exact retry replays instead of applying twice.',
    '',
    'RECOVERY (HOST_RECOVERY_REQUIRED)',
    '- If an adapter call may have reached the editor without a trustworthy result, the server records a recovery entry, blocks all further project mutations and returns HOST_RECOVERY_REQUIRED with a single-use recovery token.',
    '- Do NOT replay the uncertain operation. Call vizpex.get_state_snapshot and vizpex.recovery.status, inspect the project, then call vizpex.recovery.acknowledge {"token": "rcv_...", "note": "..."} and continue from verified state.',
    '',
    'CAPABILITY PROFILES',
    `- Active profile: ${config.profile}${config.allowAdmin ? ' (admin unlocked)' : ''}. readonly = inspection/measurement only; editor = full editing (default); admin = destructive tools gated by VIZPEX_ALLOW_ADMIN=1.`,
    '- vizpex.search_tools only shows tools the active profile may invoke.',
    '',
    'DELIVERY PRESETS (6)',
    '- social.reels_tiktok_shorts (aliases: reels, tiktok, shorts), social.youtube_landscape (youtube, landscape), social.square_feed (square), broadcast.netflix (netflix), broadcast.bbc (bbc), access.dcmp (dcmp, accessible).',
    '- Read vizpex://presets or call vizpex.presets.safe_area for exact frame sizes, safe zones, loudness targets and caption rules before laying out text or captions.',
    '',
    'REFERENCE-CLONE-MASTER v2 (mandatory when asked to clone/recreate a reference video)',
    '- Phase A: vizpex.workflows.refclone.start → vizpex.workflows.refclone.analyze (deep reference analysis: shots, cuts, palette, loudness, beats; transcribe: true is opt-in).',
    '- Phase B: vizpex.workflows.refclone.plan returns suggestions. Review source and plan with the user: apply_plan places the reference itself and requires explicit confirm_reference_assembly. Heuristic transitions default off. Remotion items are a render queue, not automatically rendered or applied.',
    '- Phase C: render the output, then 3 passes of vizpex.workflows.refclone.diff_pass. Each pass writes visual_diff.jpg with LEFT = reference and RIGHT = output at 6 timestamps plus SSIM/colour/luminance metrics. Inspect it and fix the biggest deviations between passes. Do not stop before 3 recorded passes.',
    '- Use the guided prompt "reference-clone-master" for the full step-by-step playbook.',
    '',
    'LOCAL STACK',
    '- Media processing uses local FFmpeg/ffprobe, local Python helpers (optional faster-whisper / rembg / OpenCV / Pillow / NumPy / PySceneDetect) and the bundled Remotion studio in remotion-studio/. No paid API is required; optional stock providers are only active when their env keys are configured.',
    '- Resources: vizpex://server/info, vizpex://safety/rules, vizpex://project/state, vizpex://presets, vizpex://assets/catalog, vizpex://registry/domains, vizpex://workflows/reference-clone-master and more (see resources/list). Guided prompts: prompts/list.',
  ].join('\n');
}

function toCallResult(result: object & { ok: boolean }): CallToolResult {
  const payload = result as Record<string, unknown>;
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    structuredContent: payload,
    ...(result.ok === true ? {} : { isError: true }),
  };
}

function asRecord(value: object & { ok: boolean }): { ok: boolean } & Record<string, unknown> {
  return value as { ok: boolean } & Record<string, unknown>;
}

/**
 * Create a fresh MCP server bound to the gateway. Each stdio connection or
 * Streamable HTTP session gets its own instance so protocol state is isolated,
 * while the gateway (project adapter, registry, recovery ledger) is shared.
 *
 * The server exposes exactly five always-on tools; the 700+ domain tools live
 * behind `vizpex.search_tools` + `vizpex.invoke_tool`.
 */
export function createVizpexServer(gateway: VizpexGateway): McpServer {
  const config = gateway.config;
  const server = new McpServer(
    {
      name: SERVER_NAME,
      title: SERVER_TITLE,
      version: config.version,
      description: 'Local-first video editing MCP server: 5 always-on tools over a 700+ tool registry, local FFmpeg/faster-whisper/Remotion stack, delivery presets and the reference-clone-master v2 workflow.',
    },
    {
      instructions: buildInstructions(gateway),
    },
  );

  // 1. vizpex.verify_connection ------------------------------------------------
  server.registerTool(
    'vizpex.verify_connection',
    {
      title: 'Verify connection',
      description:
        'Verify the local stack end to end: editor adapter + project graph, FFmpeg/ffprobe availability, Python interpreter and recovery status. Call this first. Read-only, no arguments.',
      inputSchema: {},
      annotations: {
        title: 'Verify connection',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const result = await gateway.verifyConnection();
      return toCallResult(asRecord(result));
    },
  );

  // 2. vizpex.get_state_snapshot ----------------------------------------------
  server.registerTool(
    'vizpex.get_state_snapshot',
    {
      title: 'Get state snapshot',
      description:
        'Read the current editor state: project, active sequence, tracks, clip counts, revision, frame rate, preset compatibility and any pending recovery records. Use the returned "revision" as expected_revision for project-mutating tools. Optionally include the full project graph and/or a timeline audit.',
      inputSchema: {
        include_graph: z.boolean().optional().describe('Include the full project graph (all sequences, clips, keyframes, transitions, caption cues). Default false.'),
        include_audit: z.boolean().optional().describe('Also run the timeline audit with the default delivery preset and attach it as "audit". Default false.'),
      },
      annotations: {
        title: 'Get state snapshot',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const snapshot = await gateway.getStateSnapshot({ includeGraph: args.include_graph === true });
      const record = asRecord(snapshot);
      if (snapshot.ok && args.include_audit === true) {
        const audit = await gateway.auditTimeline({ preset: config.defaultPreset });
        record.audit = audit;
      }
      return toCallResult(record);
    },
  );

  // 3. vizpex.audit_timeline --------------------------------------------------
  server.registerTool(
    'vizpex.audit_timeline',
    {
      title: 'Audit timeline',
      description:
        'Run a deterministic QA audit of the project: duplicate ids, invalid ranges, overlaps, broken transitions, gaps on the primary video track, clips outside the delivery preset safe area, caption compliance (CPS, WPM, line count, duration, speaker IDs, non-speech descriptions for accessible presets) and optionally missing media files. Returns issues grouped by severity and a structured summary. Read-only.',
      inputSchema: {
        sequence_id: z.string().optional().describe('Sequence id to audit. Defaults to the active sequence.'),
        preset: z.string().optional().describe(`Delivery preset id or alias: reels, youtube, square, netflix, bbc, dcmp (full ids like social.reels_tiktok_shorts also accepted). Default ${config.defaultPreset}.`),
        check_media_exists: z.boolean().optional().describe('Also check that every referenced media path exists on disk. Default false.'),
        max_issues: z.number().int().min(1).max(500).optional().describe('Maximum number of issues to return (default 100).'),
        gap_threshold_sec: z.number().min(0).max(30).optional().describe('Minimum gap on the primary video track reported as an issue (default 0.25 s).'),
        skip_captions: z.boolean().optional().describe('Skip caption linting. Default false.'),
      },
      annotations: {
        title: 'Audit timeline',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const report = await gateway.auditTimeline({
        ...(args.sequence_id !== undefined ? { sequenceId: args.sequence_id } : {}),
        ...(args.preset !== undefined ? { preset: args.preset } : { preset: config.defaultPreset }),
        ...(args.check_media_exists !== undefined ? { checkMediaExists: args.check_media_exists } : {}),
        ...(args.max_issues !== undefined ? { maxIssues: args.max_issues } : {}),
        ...(args.gap_threshold_sec !== undefined ? { gapThresholdSec: args.gap_threshold_sec } : {}),
        ...(args.skip_captions !== undefined ? { skipCaptions: args.skip_captions } : {}),
      });
      return toCallResult(asRecord(report));
    },
  );

  // 4. vizpex.search_tools ----------------------------------------------------
  server.registerTool(
    'vizpex.search_tools',
    {
      title: 'Search tools',
      description:
        'Search the full Vizpex domain tool registry (project, sequence, track, clip, keyframe, transition, audio, captions, media, assets, presets, workflows, checkpoint, recovery, timecode, marker, system, admin). Returns ranked tool summaries with argument hints; pass include_schema=true for full JSON Schemas. Results are scoped to the active capability profile. With no query it returns the first tools plus the domain list.',
      inputSchema: {
        query: z.string().max(200).optional().describe('Keywords, e.g. "scale", "xfade", "captions style", "loudness", "sfx align", or an exact tool name.'),
        domain: z.string().max(40).optional().describe('Filter by domain: project, sequence, track, clip, keyframe, transition, audio, captions, media, assets, presets, workflows, checkpoint, recovery, timecode, marker, system, admin.'),
        category: z.string().max(60).optional().describe('Filter by category label.'),
        side_effect: z.enum(['none', 'filesystem', 'project']).optional().describe('Filter by side effect. "project" tools need expected_revision.'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of results (default 20, max 100).'),
        include_schema: z.boolean().optional().describe('Include the full JSON Schema for each tool. Default false.'),
      },
      annotations: {
        title: 'Search tools',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const profile = gateway.effectiveProfile();
      const result = gateway.searchTools({
        ...(args.query !== undefined ? { query: args.query } : {}),
        ...(args.domain !== undefined ? { domain: args.domain } : {}),
        ...(args.category !== undefined ? { category: args.category } : {}),
        ...(args.side_effect !== undefined ? { side_effect: args.side_effect } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
        ...(args.include_schema !== undefined ? { include_schema: args.include_schema } : {}),
      });
      const payload: Record<string, unknown> = {
        ...result,
        profile,
      };
      // When browsing without a query, include the domain directory so clients can pick a domain next.
      if ((args.query ?? '').trim() === '' && (args.domain ?? '') === '') {
        payload.domain_directory = gateway.domainListing(profile);
      }
      return toCallResult(payload as { ok: boolean; [key: string]: unknown });
    },
  );

  // 5. vizpex.invoke_tool -----------------------------------------------------
  server.registerTool(
    'vizpex.invoke_tool',
    {
      title: 'Invoke tool',
      description:
        'Execute any domain tool found with vizpex.search_tools, e.g. {"tool": "vizpex.clip.trim", "arguments": {"clip_id": "clip_1", "start_sec": 0, "end_sec": 5, "expected_revision": 3}}. Project-mutating tools require expected_revision (from vizpex.get_state_snapshot or the previous edit result) and return post_edit_readback. Pass idempotency_key to make retries safe. On REVISION_CONFLICT re-read state; on HOST_RECOVERY_REQUIRED stop, inspect, and call vizpex.recovery.acknowledge with the returned recovery token.',
      inputSchema: {
        tool: z.string().min(1).max(120).describe('Full tool name, e.g. "vizpex.clip.add" (or the alias without the vizpex. prefix).'),
        arguments: z.record(z.string(), z.unknown()).optional().describe('Arguments object matching the tool input schema. Must include expected_revision for project-mutating tools.'),
        idempotency_key: z.string().min(1).max(200).optional().describe('Optional caller-chosen idempotency key; an identical retry with the same key replays the stored result instead of applying twice.'),
        profile: z.enum(['readonly', 'editor', 'admin']).optional().describe('Optional capability profile override that can only narrow the server profile, never widen it.'),
        client: z.string().max(100).optional().describe('Free-form caller label for diagnostics.'),
      },
      annotations: {
        title: 'Invoke tool',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await gateway.invokeTool({
        tool: args.tool,
        ...(args.arguments !== undefined ? { arguments: args.arguments } : {}),
        ...(args.idempotency_key !== undefined ? { idempotency_key: args.idempotency_key } : {}),
        ...(args.profile !== undefined ? { profile: args.profile as CapabilityProfile } : {}),
        ...(args.client !== undefined ? { client: args.client } : {}),
      });
      return toCallResult(asRecord(result));
    },
  );

  // Resources (13 static + 4 templates) and guided prompts (14).
  registerVizpexResources(server, gateway);
  registerVizpexPrompts(server);

  return server;
}
