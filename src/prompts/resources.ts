import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { join } from 'node:path';
import { DEFAULT_CAPTION_STYLE } from '../adapter/types.js';
import { ASSET_KINDS, ASSET_LEAF_FOLDERS, ASSET_TOP_FOLDERS, FOLDER_LABELS } from '../assets/schema.js';
import type { VizpexGateway } from '../gateway/gateway.js';
import { paths } from '../paths.js';
import { listPresets, safeRectForPreset } from '../presets/presets.js';
import { ALWAYS_ON_TOOL_NAMES } from '../safety/connection.js';
import {
  REFCLONE_DIFF_TIMESTAMPS,
  REFCLONE_REQUIRED_PASSES,
  REFCLONE_WORKFLOW_ID,
  REFCLONE_WORKFLOW_VERSION,
} from '../workflows/refclone.js';

/** Canonical resource URIs exposed by the server (13 static + 4 templates). */
export const STATIC_RESOURCE_URIS = [
  'vizpex://server/info',
  'vizpex://server/capabilities',
  'vizpex://safety/rules',
  'vizpex://project/state',
  'vizpex://project/graph',
  'vizpex://presets',
  'vizpex://captions/style-defaults',
  'vizpex://assets/layout',
  'vizpex://assets/catalog',
  'vizpex://registry/domains',
  'vizpex://workflows/reference-clone-master',
  'vizpex://remotion/compositions',
  'vizpex://integrations/editor-bridge',
] as const;

export const RESOURCE_TEMPLATES = [
  'vizpex://tool/{name}',
  'vizpex://presets/{presetId}',
  'vizpex://assets/entry/{id}',
  'vizpex://workflows/refclone/{sessionId}',
] as const;

export interface ResourceRegistrationInfo {
  name: string;
  uri: string;
  description: string;
}

export const RESOURCE_CATALOG: ResourceRegistrationInfo[] = [
  { name: 'Server info', uri: 'vizpex://server/info', description: 'Server identity, the 5 always-on tools, capability profiles and transport details.' },
  { name: 'Server capabilities', uri: 'vizpex://server/capabilities', description: 'Domains, tool counts, local media stack and optional external providers.' },
  { name: 'Safety rules', uri: 'vizpex://safety/rules', description: 'Revision guards, recovery protocol, process-safety rules and profile gating.' },
  { name: 'Project state', uri: 'vizpex://project/state', description: 'Compact state snapshot: active sequence, tracks, revision, recovery status.' },
  { name: 'Project graph', uri: 'vizpex://project/graph', description: 'Full project graph including every sequence, clip, keyframe and caption cue.' },
  { name: 'Delivery presets', uri: 'vizpex://presets', description: 'All 6 delivery presets with safe areas, audio targets and caption rules.' },
  { name: 'Caption style defaults', uri: 'vizpex://captions/style-defaults', description: 'Default caption style keys, built-in style presets and kinetic caption metrics.' },
  { name: 'Asset library layout', uri: 'vizpex://assets/layout', description: 'The 30-leaf asset folder layout, asset kinds, manifest v2.0 and catalog conventions.' },
  { name: 'Asset catalog', uri: 'vizpex://assets/catalog', description: 'The 97-entry starter catalog across 29 content leaf folders.' },
  { name: 'Registry domains', uri: 'vizpex://registry/domains', description: 'Every searchable tool domain with counts and example tools.' },
  { name: 'Reference clone workflow', uri: 'vizpex://workflows/reference-clone-master', description: 'reference-clone-master v2 specification: Phase A analysis, Phase B hybrid routing, Phase C 3 diff passes.' },
  { name: 'Remotion compositions', uri: 'vizpex://remotion/compositions', description: 'Remotion studio compositions (SpringCameraRig, KineticCaptions, LayeredSubjectScene, HookAndCTACard) and render commands.' },
  { name: 'Editor bridge contract', uri: 'vizpex://integrations/editor-bridge', description: 'HTTP + WebSocket contract for plugging a desktop editor into the bridge adapter.' },
  { name: 'Tool detail', uri: 'vizpex://tool/{name}', description: 'Full schema, profile, side effects and usage for any registry tool.' },
  { name: 'Preset detail', uri: 'vizpex://presets/{presetId}', description: 'One delivery preset with safe rect pixels and caption rules.' },
  { name: 'Asset entry', uri: 'vizpex://assets/entry/{id}', description: 'A manifest entry or starter catalog entry by id.' },
  { name: 'Reference clone session', uri: 'vizpex://workflows/refclone/{sessionId}', description: 'Status, analysis, plan and diff passes for one reference-clone session.' },
];

const CAPTION_STYLE_PRESETS: Record<string, { label: string; description: string; values: Record<string, unknown> }> = {
  reels_kinetic: {
    label: 'Reels kinetic captions',
    description: 'Bold 1–3 word kinetic pages tuned for the Reels/TikTok/Shorts safe area (top 14% and bottom 22% clear, right 15% clear).',
    values: { font_size_px: 84, font_weight: 900, words_per_page: 2, position_y_pct: 60, max_width_pct: 72, uppercase: true, stroke_width_px: 10, active_word_color: '#FFE45C', highlight_color: '#FF3D81' },
  },
  tiktok_pop: {
    label: 'TikTok pop captions',
    description: 'One-word-at-a-time high-energy pop captions with cyan/red highlight accents.',
    values: { font_size_px: 88, font_weight: 900, words_per_page: 1, position_y_pct: 58, uppercase: true, stroke_width_px: 12, active_word_color: '#25F4EE', highlight_color: '#FE2C55' },
  },
  youtube_clean: {
    label: 'YouTube clean captions',
    description: 'Readable 4–5 word captions with a soft backdrop box, positioned above the player controls.',
    values: { font_size_px: 64, font_weight: 700, words_per_page: 5, position_y_pct: 88, max_width_pct: 80, uppercase: false, background_opacity: 0.55 },
  },
  netflix_box: {
    label: 'Netflix broadcast captions',
    description: 'Boxed, 2-line captions with high-contrast text for the Netflix delivery preset (≤ 20 CPS, 2 lines).',
    values: { font_size_px: 56, font_weight: 600, words_per_page: 6, position_y_pct: 86, uppercase: true, background_opacity: 0.75, stroke_width_px: 0, animation_duration_frames: 1 },
  },
  bbc_box: {
    label: 'BBC broadcast captions',
    description: 'Boxed 2-line captions at 160–180 WPM reading pace for the BBC delivery preset (−23 LUFS).',
    values: { font_size_px: 52, font_weight: 700, words_per_page: 6, position_y_pct: 86, uppercase: false, background_opacity: 0.85, stroke_width_px: 0, animation_duration_frames: 1 },
  },
  dcmp_accessible: {
    label: 'DCMP accessible captions',
    description: 'Solid black box, sentence case, speaker IDs and non-speech descriptions for accessible and educational delivery.',
    values: { font_size_px: 56, font_weight: 700, words_per_page: 6, position_y_pct: 84, max_width_pct: 84, uppercase: false, background_opacity: 1, animation_duration_frames: 1 },
  },
  podcast_minimal: {
    label: 'Podcast minimal captions',
    description: 'Clean sentence-case captions for talking-head and podcast clips with light backdrop.',
    values: { font_size_px: 58, font_weight: 700, words_per_page: 5, position_y_pct: 84, uppercase: false, background_opacity: 0.65 },
  },
};

const EDITOR_BRIDGE_CONTRACT = {
  overview: 'Optional bridge adapter that connects Vizpex to a running desktop editor host. The default local adapter is file-backed and needs no host.',
  enable: 'Set VIZPEX_ADAPTER=bridge and VIZPEX_EDITOR_BRIDGE_URL=http://127.0.0.1:51847 (optionally VIZPEX_BRIDGE_TOKEN).',
  http_endpoints: [
    { method: 'GET', path: '/health', response: '{ ok: boolean, backend: string, detail?: string }', auth: 'none' },
    { method: 'GET', path: '/graph', response: 'ProjectGraph (project_id, name, revision, active_sequence_id, settings, sequences[], caption_tracks[], caption_style)' },
    { method: 'GET', path: '/revision', response: '{ revision: number }' },
    { method: 'POST', path: '/patch', request: '{ patches: EditorPatch[], expected_revision: number, idempotency_key?: string, source?: string }', response: '{ ok, revision, project_id, applied, operations, changes[], replayed? }', errors: ['REVISION_CONFLICT (409)', 'PATCH_INVALID (400)', 'uncertain 5xx/timeout → HOST_RECOVERY_REQUIRED'] },
    { method: 'POST', path: '/rollback', request: '{ checkpoint_id: string, expected_revision?: number }', response: 'RollbackResult' },
    { method: 'GET', path: '/checkpoints', response: '{ checkpoints: CheckpointInfo[] }' },
    { method: 'POST', path: '/dry-run', request: '{ patches: EditorPatch[], expected_revision?: number }', response: 'DryRunResult' },
    { method: 'POST', path: '/undo', request: '{ expected_revision?: number }', response: 'RollbackResult' },
    { method: 'POST', path: '/redo', request: '{ expected_revision?: number }', response: 'RollbackResult' },
  ],
  websocket: { path: '/ws', events: ['revision', 'project_changed', 'heartbeat'] },
  contract_rules: [
    'The bridge must be idempotent per idempotency_key and must reject a reused key with different patches.',
    'Mutations must be atomic: either every patch applies at expected_revision or none do.',
    'A transport failure after the request was sent must surface as an uncertain outcome, never as a silent success.',
    'The bridge must never execute shell strings supplied by the client.',
  ],
  patch_ops_reference: 'Call vizpex.search_tools with domain "project" or read vizpex://tool/<name> for argument schemas; every mutating tool maps to EditorPatch operations applied atomically by the adapter.',
};

const REMOTION_COMPOSITIONS = [
  { id: 'HookAndCTACard', file: 'remotion-studio/src/compositions/HookAndCTACard.tsx', purpose: 'Bold kinetic hook and call-to-action cards with preset-safe typography and optional subject cutout.' },
  { id: 'KineticCaptions', file: 'remotion-studio/src/compositions/KineticCaptions.tsx', purpose: 'Word-level kinetic captions (1–3 words per line) that respect per-preset safe areas and speaker colours.' },
  { id: 'LayeredSubjectScene', file: 'remotion-studio/src/compositions/LayeredSubjectScene.tsx', purpose: 'Foreground subject cutout over animated backgrounds, headlines and UI callouts.' },
  { id: 'SpringCameraRigDemo', file: 'remotion-studio/src/compositions/SpringCameraRigDemo.tsx', purpose: 'Spring-physics camera moves (push-ins, parallax pans, punch-ins) on video and stills.' },
];

function jsonResource(uri: URL, payload: unknown): { contents: Array<{ uri: string; mimeType: string; text: string }> } {
  return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }] };
}

function errorResource(uri: URL, code: string, message: string): { contents: Array<{ uri: string; mimeType: string; text: string }> } {
  return jsonResource(uri, { ok: false, code, message });
}

export function registerVizpexResources(server: McpServer, gateway: VizpexGateway): void {
  const config = gateway.config;
  const reg = (name: string, uri: string, info: { title: string; description: string }, handler: (uri: URL) => unknown | Promise<unknown>) => {
    server.registerResource(name, uri, { title: info.title, description: info.description, mimeType: 'application/json' }, async (requestUri) => {
      return jsonResource(requestUri, await handler(requestUri));
    });
  };

  reg('server-info', 'vizpex://server/info', { title: 'Server info', description: 'Server identity, always-on tools, profiles and transports.' }, () => ({
    ok: true,
    name: '@vizpex/mcp-server',
    display_name: 'Vizpex MCP Server',
    version: config.version,
    description: 'Local-first video editing MCP server for the Vizpex editor: 700+ domain tools behind a 5-tool always-on surface, local FFmpeg / faster-whisper / Remotion stack, delivery presets and the reference-clone-master v2 workflow.',
    always_on_tools: [...ALWAYS_ON_TOOL_NAMES],
    capability_profiles: {
      readonly: 'Inspection, lint, audit, search and measurement tools. No project mutations.',
      editor: 'Default profile. Full timeline editing, media, captions, assets and workflow tools.',
      admin: 'Gated by VIZPEX_ALLOW_ADMIN=1. Destructive reset, purge and bulk override tools.',
    },
    active_profile: config.profile,
    allow_admin: config.allowAdmin,
    transports: {
      stdio: 'vizpex-mcp stdio (default; for Claude Desktop, Claude Code, Cursor, OpenCode, Codex and other local MCP clients)',
      streamable_http: `vizpex-mcp http (Streamable HTTP at /mcp with OAuth 2.1 + PKCE; default http://${config.httpHost}:${config.httpPort}/mcp)`,
    },
    editor_adapter: { active: config.adapter, bridge_url: config.adapter === 'bridge' ? config.bridgeUrl : null, local_project_store: config.adapter === 'local' ? config.projectStore : null },
    default_preset: config.defaultPreset,
  }));

  reg('server-capabilities', 'vizpex://server/capabilities', { title: 'Server capabilities', description: 'Domains, tool counts, local stack and optional providers.' }, () => {
    const counts = gateway.registry.counts();
    return {
      ok: true,
      registry: {
        total_tools: counts.total,
        searchable_domain_tools: counts.searchable,
        by_profile: counts.by_profile,
        by_side_effect: counts.by_side_effect,
        domains: gateway.registry.domainListing ? gateway.registry.domainListing() : [],
      },
      editing: ['project/sequence/track/marker management', 'clip lifecycle, transforms, crops, colour, compositing, typography, speed and keyframes', '56 cross-fade transitions', 'audio chain, mixing, ducking and loudness targets', 'captions: cues, kinetic style, linting, transcription, sidecars'],
      media: ['FFmpeg probes, proxies, transcode, frames, contact sheets, loudness analysis/normalization, silence + scene detection, xfade, subtitle burn-in, preset exports'],
      assets: ['30-leaf asset library', 'assets_manifest.json v2.0 with SFX peak offsets', '97-entry starter catalog', 'env-gated optional stock providers (Pexels, Pixabay, Freesound, Unsplash)'],
      workflows: ['reference-clone-master v2', 'Remotion studio compositions', 'delivery preset exports and audits'],
      local_stack: { ffmpeg: config.ffmpegPath, ffprobe: config.ffprobePath, python: config.pythonPath, whisper_model: config.whisper.model, remotion_studio: 'remotion-studio/', paid_apis_required: false },
      optional_providers: {
        pexels: Boolean(config.providers.pexelsApiKey),
        pixabay: Boolean(config.providers.pixabayApiKey),
        freesound: Boolean(config.providers.freesoundApiKey),
        unsplash: Boolean(config.providers.unsplashAccessKey),
      },
    };
  });

  reg('safety-rules', 'vizpex://safety/rules', { title: 'Safety rules', description: 'Revision guards, recovery protocol, profile gating and process-safety rules.' }, () => ({
    ok: true,
    revision_guard: {
      rule: 'Every project-mutating tool (side_effect "project") requires expected_revision from vizpex.get_state_snapshot or a previous edit response.',
      missing_revision: 'Returns EXPECTED_REVISION_REQUIRED without touching the project.',
      stale_revision: 'Returns REVISION_CONFLICT with expected_revision and actual_revision. Re-read state and replan.',
      post_edit_readback: 'Every successful project mutation is followed by a fresh project graph read; the result carries post_edit_readback with verified: true/false.',
    },
    recovery_protocol: {
      trigger: 'When an adapter call may have reached the editor but no trustworthy result came back (timeout, dropped connection, 5xx), the gateway records a HOST_RECOVERY_REQUIRED entry and blocks all further project mutations.',
      steps: [
        'Call vizpex.get_state_snapshot or vizpex.recovery.status to read pending recovery entries (token hints are shown; the token is returned once when the uncertain outcome occurs).',
        'Inspect the editor/project state to decide whether the uncertain operation applied.',
        'Call vizpex.recovery.acknowledge with the single-use recovery token (and an optional note).',
        'Re-read the project revision and continue from verified state.',
      ],
      never: 'Never blindly replay an uncertain operation before acknowledgement; the idempotency key protects exact retries, but the host may have partially applied the change.',
    },
    profiles: {
      readonly: 'Blocked from tools whose profile is editor or admin (CAPABILITY_DENIED).',
      editor: 'Blocked from admin tools.',
      admin: 'Requires VIZPEX_ALLOW_ADMIN=1 at startup and confirm phrases such as RESET, PURGE, RENAME, REMOVE on destructive tools.',
    },
    process_safety: [
      'All external processes (FFmpeg, ffprobe, Python scripts) are spawned with argument arrays — never shell strings.',
      'Every process has an explicit timeout and bounded output buffers.',
      'No arbitrary script execution tool exists. Python helper scripts are fixed package files with typed arguments.',
      'File writes are atomic (write temp + rename); secrets and tokens are stored hashed or never persisted.',
      'External stock providers are optional, disabled unless their API key env var is set, and never required by core workflows.',
    ],
  }));

  reg('project-state', 'vizpex://project/state', { title: 'Project state', description: 'Compact state snapshot with active sequence, revision and recovery status.' }, async () => gateway.getStateSnapshot());

  reg('project-graph', 'vizpex://project/graph', { title: 'Project graph', description: 'Full project graph including every sequence, clip, keyframe, marker, transition and caption cue.' }, async () => {
    const graph = await gateway.adapter.getProjectGraph();
    return { ok: true, graph };
  });

  reg('presets', 'vizpex://presets', { title: 'Delivery presets', description: 'All 6 delivery presets with safe areas, audio targets and caption rules.' }, () => ({
    ok: true,
    count: 6,
    presets: listPresets().map((preset) => ({
      ...preset,
      safe_rect_normalized: safeRectForPreset(preset),
      caption_style_preset: preset.id === 'social.reels_tiktok_shorts' ? 'reels_kinetic' : preset.id === 'social.youtube_landscape' ? 'youtube_clean' : preset.id === 'social.square_feed' ? 'reels_kinetic' : preset.id === 'broadcast.netflix' ? 'netflix_box' : preset.id === 'broadcast.bbc' ? 'bbc_box' : 'dcmp_accessible',
    })),
  }));

  reg('caption-style-defaults', 'vizpex://captions/style-defaults', { title: 'Caption style defaults', description: 'Default caption style keys, built-in style presets and kinetic caption metrics.' }, () => ({
    ok: true,
    default_style: DEFAULT_CAPTION_STYLE,
    style_keys: Object.keys(DEFAULT_CAPTION_STYLE),
    numeric_style_tools: 'For every numeric style key there are vizpex.captions.set_<key>, vizpex.captions.nudge_<key> and vizpex.captions.reset_<key> tools.',
    style_presets: CAPTION_STYLE_PRESETS,
    preset_style_tool: 'vizpex.captions.fit_style_to_preset {"preset": "<preset id or alias>"}',
    delivery_rules: {
      reels: '1–3 words per line, clear of the top 14%, bottom 22% and right 15% safe zones.',
      netflix: 'High-contrast box, ≤ 20 CPS, max 2 lines, timing synced to dialogue and shot changes.',
      bbc: '160–180 WPM reading pace, max 2 lines, boxed captions.',
      dcmp: 'Speaker IDs for every speaker plus [bracketed] non-speech descriptions.',
    },
  }));

  reg('assets-layout', 'vizpex://assets/layout', { title: 'Asset library layout', description: 'The 30-leaf asset folder layout, manifest v2.0 and catalog conventions.' }, () => ({
    ok: true,
    asset_root: config.assetRoot,
    leaf_folder_count: ASSET_LEAF_FOLDERS.length,
    top_folders: ASSET_TOP_FOLDERS.map((folder) => ({ folder, label: FOLDER_LABELS[folder], leaves: ASSET_LEAF_FOLDERS.filter((leaf) => leaf.startsWith(`${folder}/`)) })),
    leaf_folders: ASSET_LEAF_FOLDERS,
    kinds: ASSET_KINDS,
    manifest: {
      path: '<asset_root>/assets_manifest.json',
      schema_version: '2.0',
      key_fields: ['schema_version', 'generated_at', 'asset_root', 'library', 'leaf_folder_count', 'counts', 'entries[]'],
      entry_fields: ['id', 'title', 'rel_path', 'folder', 'kind', 'format', 'bytes', 'sha256', 'duration_sec', 'width', 'height', 'fps', 'has_alpha', 'audio{channels,sample_rate,peak_db,peak_offset_sec,loudness_lufs}', 'tags', 'catalog_id', 'source', 'added_at', 'updated_at'],
      sfx_alignment: 'For SFX, audio.peak_offset_sec is the seconds-from-start position of the absolute amplitude peak. vizpex.assets.sfx_place_aligned places the clip so that the peak lands on target_sec.',
    },
    scripts: {
      scaffold: 'python3 scripts/setup_folders.py --root <asset_root>',
      ingest: 'python3 scripts/ingest_and_index.py --root <asset_root>',
      fetch_optional: 'python3 scripts/fetch_assets_cli.py --provider pexels --query "..." (requires provider API key)',
    },
    cache_folder: '99_Normalized_Cache is generated by normalization tools and is never catalogued.',
  }));

  reg('assets-catalog', 'vizpex://assets/catalog', { title: 'Asset catalog', description: 'The 97-entry starter catalog across 29 content leaf folders.' }, async () => {
    const catalog = await gateway.getAssetCatalog();
    return {
      ok: true,
      name: catalog?.name ?? null,
      description: catalog?.description ?? null,
      catalog_entry_count: catalog?.entries.length ?? 0,
      entries: catalog?.entries ?? [],
    };
  });

  reg('registry-domains', 'vizpex://registry/domains', { title: 'Registry domains', description: 'Every searchable tool domain with counts and example tools.' }, () => {
    const counts = gateway.registry.counts();
    return {
      ok: true,
      total: counts.total,
      searchable: counts.searchable,
      by_profile: counts.by_profile,
      by_side_effect: counts.by_side_effect,
      domains: gateway.registry.domainListing ? gateway.registry.domainListing() : gateway.registry.domains().map((domain) => ({ domain, count: counts.by_domain[domain] ?? 0, example_tools: [] })),
      how_to_use: 'Call vizpex.search_tools {"query": "..."} or {"domain": "clip", "limit": 50, "include_schema": true}, then vizpex.invoke_tool {"tool": "vizpex.<domain>.<action>", "arguments": {...}}.',
    };
  });

  reg('reference-clone-workflow', 'vizpex://workflows/reference-clone-master', { title: 'Reference clone workflow', description: 'reference-clone-master v2 specification.' }, () => ({
    ok: true,
    workflow_id: REFCLONE_WORKFLOW_ID,
    version: REFCLONE_WORKFLOW_VERSION,
    mandatory: true,
    summary: 'Study a reference video deeply, route every beat to the best production engine (Remotion compositions vs editor patches), then iterate through 3 side-by-side visual diff passes until the output matches the reference.',
    phases: [
      {
        phase: 'A',
        name: 'Deep reference analysis',
        tool: 'vizpex.workflows.refclone.analyze',
        outputs: ['duration/dimensions/fps/codecs', 'beat segmentation (hook/body/cta)', 'shot list with per-shot palette, brightness and motion score', 'scene cut timestamps', 'palette swatches', 'integrated loudness / true peak', 'optional faster-whisper transcript (opt-in transcribe: true)'],
        notes: 'Cheap by default: no paid APIs and no transcription unless transcribe=true.',
      },
      {
        phase: 'B',
        name: 'Hybrid routing plan and apply',
        tools: ['vizpex.workflows.refclone.plan', 'vizpex.workflows.refclone.apply_plan'],
        outputs: ['per-beat routing suggestions: Remotion compositions vs editor patches', 'reference-source assembly only after explicit confirmation and with expected_revision; suggested transitions default off', 'Remotion render queue with props and output paths, not automatically rendered or placed'],
      },
      {
        phase: 'C',
        name: 'Side-by-side visual diff loop',
        tool: 'vizpex.workflows.refclone.diff_pass',
        required_passes: REFCLONE_REQUIRED_PASSES,
        timestamps_per_pass: REFCLONE_DIFF_TIMESTAMPS,
        outputs: ['visual_diff.jpg with LEFT = reference and RIGHT = output at 6 timestamps', 'SSIM / colour / luminance metrics per timestamp', 'reviewer notes and next-pass actions'],
        notes: 'Render the output cut, call diff_pass, open visual_diff.jpg, fix the largest deviations, and repeat until 3 passes are recorded and the diff is acceptable.',
      },
    ],
    session_tools: ['vizpex.workflows.refclone.start', 'vizpex.workflows.refclone.analyze', 'vizpex.workflows.refclone.plan', 'vizpex.workflows.refclone.apply_plan', 'vizpex.workflows.refclone.set_output', 'vizpex.workflows.refclone.diff_pass', 'vizpex.workflows.refclone.status', 'vizpex.workflows.refclone.list', 'vizpex.workflows.refclone.abort'],
    artifacts: '<stateDir>/refclone/artifacts/<session_id>/ (frames, palettes, contact sheets, visual_diff_pass_<n>.jpg)',
  }));

  reg('remotion-compositions', 'vizpex://remotion/compositions', { title: 'Remotion compositions', description: 'Remotion studio compositions and render commands.' }, () => ({
    ok: true,
    studio_dir: paths.remotionStudio,
    compositions: REMOTION_COMPOSITIONS,
    components: [
      { name: 'SpringCameraRig', file: 'remotion-studio/src/components/SpringCameraRig.tsx', purpose: 'Configurable spring camera rig (zoom, pan, rotate, parallax) for push-ins, punch-ins and camera swings.' },
      { name: 'KineticCaptions', file: 'remotion-studio/src/components/KineticCaptions.tsx', purpose: 'Word-level kinetic caption renderer supporting reels_kinetic, tiktok_pop, youtube_clean, netflix_box, bbc_box, dcmp_accessible and podcast_minimal styles with safe-area awareness.' },
      { name: 'LayeredSubjectScene', file: 'remotion-studio/src/components/LayeredSubjectScene.tsx', purpose: 'Layered compositing: background, foreground subject cutout, headline and CTA layers with independent motion.' },
      { name: 'HookAndCTACard', file: 'remotion-studio/src/components/HookAndCTACard.tsx', purpose: 'Kinetic hook and CTA title cards with accent shapes and spring entrances.' },
    ],
    render_commands: [
      'cd remotion-studio && npm run studio',
      'cd remotion-studio && npx remotion render src/index.ts KineticCaptions out/captions.mp4 --props=props.json',
      'node remotion-studio/scripts/render.mjs --composition HookAndCTACard --props props.json --out out/hook.mp4',
    ],
    props_contract: 'All compositions accept inputProps typed in remotion-studio/src/lib/types.ts (fps, width, height, preset, safeArea, palette, captions, subject, headline, cta).',
  }));

  reg('editor-bridge-contract', 'vizpex://integrations/editor-bridge', { title: 'Editor bridge contract', description: 'HTTP + WebSocket contract for the optional bridge adapter.' }, () => ({ ok: true, ...EDITOR_BRIDGE_CONTRACT }));

  // ---- Resource templates -------------------------------------------------

  server.registerResource(
    'tool-detail',
    new ResourceTemplate('vizpex://tool/{name}', { list: undefined }),
    { title: 'Tool detail', description: 'Full schema, profile, side effects and usage for a registry tool.', mimeType: 'application/json' },
    async (uri, variables) => {
      const rawName = Array.isArray(variables.name) ? variables.name[0] : variables.name;
      const decoded = decodeURIComponent(String(rawName ?? ''));
      const tool = gateway.registry.resolve ? gateway.registry.resolve(decoded) : gateway.registry.get(decoded);
      if (!tool) return errorResource(uri, 'TOOL_NOT_FOUND', `No tool matched "${decoded}". Use vizpex://registry/domains or vizpex.search_tools.`);
      return jsonResource(uri, {
        ok: true,
        name: tool.name,
        title: tool.title,
        summary: tool.summary,
        description: tool.description,
        domain: tool.domain,
        category: tool.category,
        profile: tool.profile,
        side_effect: tool.side_effect,
        tags: tool.tags,
        ...(tool.estimated_seconds !== undefined ? { estimated_seconds: tool.estimated_seconds } : {}),
        input_schema: tool.input_schema,
        invocation: { tool: 'vizpex.invoke_tool', arguments: { tool: tool.name, arguments: {} } },
      });
    },
  );

  server.registerResource(
    'preset-detail',
    new ResourceTemplate('vizpex://presets/{presetId}', { list: undefined }),
    { title: 'Preset detail', description: 'One delivery preset with safe rect pixels and caption rules.', mimeType: 'application/json' },
    async (uri, variables) => {
      const raw = Array.isArray(variables.presetId) ? variables.presetId[0] : variables.presetId;
      const id = decodeURIComponent(String(raw ?? '')).toLowerCase();
      const preset = listPresets().find((item) => item.id === id || item.id.endsWith(`.${id}`) || item.id.split('.')[1]?.startsWith(id));
      if (!preset) return errorResource(uri, 'UNKNOWN_PRESET', `No preset matched "${id}". Available: ${listPresets().map((p) => p.id).join(', ')}.`);
      return jsonResource(uri, { ok: true, preset, safe_rect_normalized: safeRectForPreset(preset) });
    },
  );

  server.registerResource(
    'asset-entry',
    new ResourceTemplate('vizpex://assets/entry/{id}', { list: undefined }),
    { title: 'Asset entry', description: 'A manifest entry or starter catalog entry by id.', mimeType: 'application/json' },
    async (uri, variables) => {
      const raw = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const id = decodeURIComponent(String(raw ?? ''));
      const library = await gateway.loadAssetLibrary();
      const entry = library.getEntry(id);
      const catalogEntry = library.getCatalogEntry(id) ?? (entry?.catalog_id ? library.getCatalogEntry(entry.catalog_id) : null);
      if (!entry && !catalogEntry) return errorResource(uri, 'NOT_FOUND', `No manifest or catalog asset matched "${id}".`);
      return jsonResource(uri, {
        ok: true,
        asset_root: library.assetRoot,
        manifest_loaded: library.isLoaded,
        entry,
        absolute_path: entry ? join(library.assetRoot, entry.rel_path) : null,
        catalog_entry: catalogEntry,
      });
    },
  );

  server.registerResource(
    'refclone-session',
    new ResourceTemplate('vizpex://workflows/refclone/{sessionId}', { list: undefined }),
    { title: 'Reference clone session', description: 'Status, analysis, plan and diff passes for one reference-clone session.', mimeType: 'application/json' },
    async (uri, variables) => {
      const raw = Array.isArray(variables.sessionId) ? variables.sessionId[0] : variables.sessionId;
      const id = decodeURIComponent(String(raw ?? ''));
      try {
        const status = await gateway.refclone.status(id);
        return jsonResource(uri, { ok: true, ...status });
      } catch (error) {
        return errorResource(uri, 'SESSION_NOT_FOUND', error instanceof Error ? error.message : String(error));
      }
    },
  );
}
