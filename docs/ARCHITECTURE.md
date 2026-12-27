# Architecture

Vizpex MCP Server is a local Node.js (ESM, TypeScript) service that turns any MCP client into a video-editing workstation. This document describes each layer, the request lifecycle and the extension points.

## Layer map

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ MCP clients (Claude Desktop / Claude Code / Cursor / OpenCode / Codex / …)   │
└───────────────┬──────────────────────────────────────────┬───────────────────┘
                │ stdio JSON-RPC                           │ Streamable HTTP /mcp
┌───────────────▼──────────────────────────────────────────▼───────────────────┐
│ src/cli.ts             src/gateway/http.ts + oauth.ts                        │
│  stdio │ http │ doctor │ tools │ prompts │ resources │ version                │
└───────────────┬──────────────────────────────────────────────────────────────┘
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ src/server.ts — createVizpexServer(gateway)                                  │
│   McpServer "vizpex-mcp-server"                                              │
│   5 tools · 13 resources · 4 resource templates · 14 prompts                 │
└───────────────┬──────────────────────────────────────────────────────────────┘
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ src/gateway/gateway.ts — VizpexGateway                                       │
│   searchTools · domainListing · invokeTool · getStateSnapshot ·              │
│   auditTimeline · verifyConnection · describe                                │
└───┬─────────────┬──────────────┬───────────────┬──────────────┬──────────────┘
    │             │              │               │              │
┌───▼───────┐ ┌───▼────────┐ ┌───▼─────────┐ ┌───▼────────┐ ┌───▼──────────────┐
│ registry/ │ │ safety/    │ │ adapter/    │ │ presets/   │ │ workflows/       │
│ 855 tools │ │ recovery   │ │ Local /    │ │ 6 presets  │ │ RefCloneManager  │
│ 18 domains│ │ audit      │ │ Http       │ │ compliance │ │ refclone v2      │
│ 3 profiles│ │ snapshot   │ │ EditorPatch│ │            │ │                  │
└───────────┘ │ connection │ └───────────┘ └────────────┘ └──────────────────┘
              └────────────┘
┌───────────────┬───────────────┬───────────────┬───────────────┬──────────────┐
│ media/        │ assets/       │ prompts/      │ scripts/      │ remotion-    │
│ FFmpegRunner  │ AssetLibrary  │ resources.ts  │ 9 Python      │ studio/      │
│ process/      │ manifest v2.0 │ prompts.ts    │ helpers       │ Remotion 4   │
│ timecode/     │ schema/search │               │ build-*.mjs   │ compositions │
│ captions      │               │               │               │              │
└───────────────┴───────────────┴───────────────┴───────────────┴──────────────┘
```

Source layout (`src/`):

| Path | Responsibility |
| --- | --- |
| `cli.ts` | `vizpex-mcp` binary: argument parsing, `.env` loading, stdio/HTTP startup, `doctor`, `tools`, `prompts`, `resources`, `version`, `help`. |
| `version.ts` | `VERSION`, `CLI_BANNER = "vizpex-mcp"`, `PACKAGE_NAME = "@vizpex/mcp-server"`. |
| `config.ts` | `loadConfig()` from environment; profile resolution (`readonly` / `editor` / `admin` + `VIZPEX_ALLOW_ADMIN`). |
| `paths.ts` | Package root resolution for both `src/` (tsx/vitest) and `dist/` (compiled package / MCPB). |
| `server.ts` | MCP surface: five always-on tools, resources, prompts. |
| `index.ts` | Library barrel re-exporting the public API. |
| `gateway/` | `VizpexGateway`, OAuth provider, HTTP app/server. |
| `registry/` | Tool definition helpers, schema DSL, validation, matrices, registry, `tools/*.ts`. |
| `adapter/` | `EditorAdapter` contract, patch types, errors, local and HTTP adapters, factory. |
| `media/` | Safe process execution, FFmpeg runner, ffprobe parsing, timecode, caption text handling. |
| `presets/` | Delivery preset data and deterministic compliance/caption lint engines. |
| `assets/` | Asset library schema, manifest v2.0 validation, catalog loading, ranked search. |
| `safety/` | Recovery ledger, timeline audit, state snapshot, connection verification. |
| `workflows/` | `reference-clone-master v2` session manager (`RefCloneManager`) and routing plan builder. |
| `prompts/` | Resource catalog + resource templates, guided prompt catalog. |
| `util/` | `VizpexError` / `UncertainOutcomeError`, atomic JSON writes, hashing, ids, cloning. |

## MCP surface (`src/server.ts`)

`createVizpexServer(gateway, options?)` builds an `McpServer` named `vizpex-mcp-server` and registers **exactly five** tools:

1. `vizpex.verify_connection` → `gateway.verifyConnection()`
2. `vizpex.get_state_snapshot` → `gateway.getStateSnapshot({ includeGraph, include_audit })`
3. `vizpex.audit_timeline` → `gateway.auditTimeline({ sequence_id, preset, … })`
4. `vizpex.search_tools` → `gateway.searchTools({ query, domain, category, side_effect, limit, profile })` plus `domain_directory`
5. `vizpex.invoke_tool` → `gateway.invokeTool({ tool, arguments, idempotency_key, profile, client })`

Every tool result is serialized as pretty-printed JSON in a single `text` content block and mirrored into `structuredContent`; failures set `isError: true`. The server also registers 13 static resources, 4 resource templates and 14 prompts, and exposes instructions describing the five-tool workflow and safety rules.

The server never registers a sixth tool. All 855 domain tools are reached through `search_tools` + `invoke_tool`, which keeps every client's tool list small and avoids context-window blow-up.

## Gateway request lifecycle (`src/gateway/gateway.ts`)

`VizpexGateway.invokeTool` never throws; it converts every outcome into a structured result `{ ok, tool, duration_ms, ... }` or `{ ok: false, tool, duration_ms, code, message, details? }`:

| Step | Behaviour | Failure code |
| --- | --- | --- |
| 1. Resolve tool | Accepts `vizpex.<domain>.<action>` or `domain.action`; unknown names return ranked suggestions. | `TOOL_NOT_FOUND` |
| 2. Profile gate | `effective = min(configured, requested)`; admin tools additionally need `config.allowAdmin`. | `CAPABILITY_DENIED` |
| 3. Recovery gate | For `side_effect: "project"`, refuse while a pending recovery record exists. | `HOST_RECOVERY_REQUIRED` |
| 4. Revision guard | For `side_effect: "project"`, `expected_revision` must be present (positive integer, declared in schema). | `EXPECTED_REVISION_REQUIRED` / `INVALID_ARGUMENTS` |
| 5. Schema validation | Hand-rolled JSON-Schema subset validator (`src/registry/json-schema.ts`) covering types, required, enum, const, bounds, lengths, patterns, items, additionalProperties; then schema defaults are applied. | `INVALID_ARGUMENTS` (`details.issues`) |
| 6. Idempotency key | Caller key, else `gw_<sha256(tool + "|" + stableStringify(args))[0..40]>`. | – |
| 7. Handler | Tool handler runs with `ToolContext` (adapter, config, ffmpeg, recovery, refclone, registry, asset loaders, expectedRevision, idempotencyKey, toolName, profile). | Tool-specific `VizpexError` or `TOOL_EXECUTION_FAILED` / `TOOL_CONTRACT_VIOLATION` |
| 8. Uncertain outcome | `UncertainOutcomeError` (or any `VizpexError` flagged uncertain) records a recovery entry with hashed arguments and last-known revision, then returns `HOST_RECOVERY_REQUIRED` with a single-use token. | `HOST_RECOVERY_REQUIRED` |
| 9. Readback | For `side_effect: "project"` success results, the graph is read again; the reported revision must match and the readback block is attached. | `READBACK_MISMATCH` / `READBACK_FAILED` |

Tool handlers use the helpers in `src/registry/tool-helpers.ts` (`applyAndReadback`, `appliedResponse`, `requireExpectedRevision`, `summarizeReadback`, `sequenceById`, `findClipAnywhere`, `findTrackAnywhere`, `clipSummary`, `sequenceSummary`, `trackSummary`, `lastTargetId`, `explorePatchTarget`) to build patches, apply them through the adapter and attach a compact readback summary; the gateway-level readback then verifies the reported revision against a fresh graph read.

Search and domain listings are served from lazily built profile-scoped registry views, so a `readonly` server never advertises editor or admin tools. `getStateSnapshot` combines `buildStateSnapshot`, recovery status and registry counts; `auditTimeline` delegates to `src/safety/audit.ts`; `verifyConnection` delegates to `src/safety/connection.ts`; `describe()` returns the five tools, counts, profile and capabilities.

### Error model (`src/util/result.ts`)

- `VizpexError(code, message, { details?, cause? })` — expected, structured failures. `toJSON()` → `{ code, message, details? }`.
- `UncertainOutcomeError(message, details?)` — the host may or may not have applied a mutation. Marked `uncertain = true`; never retried automatically.
- Adapter errors (`src/adapter/errors.ts`): `RevisionConflictError` (`REVISION_CONFLICT`), `PatchInvalidError` (`PATCH_INVALID`), `BridgeUnavailableError` (`BRIDGE_UNAVAILABLE`), `ProjectStoreError`.
- Stable gateway codes: `TOOL_NOT_FOUND`, `CAPABILITY_DENIED`, `HOST_RECOVERY_REQUIRED`, `EXPECTED_REVISION_REQUIRED`, `INVALID_ARGUMENTS`, `REVISION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `READBACK_MISMATCH`, `READBACK_FAILED`, `TOOL_EXECUTION_FAILED`, `TOOL_CONTRACT_VIOLATION`, `RECOVERY_TOKEN_INVALID`.

## Registry (`src/registry/`)

- `define.ts` — `tool(name, spec)` validates the `vizpex.<domain>.<action>` naming pattern, sets `profile` (default `editor`), `side_effect` (default `none`), and injects `expected_revision` into every `side_effect: "project"` schema via `ensureExpectedRevisionSchema` (unless the tool already declares it).
- `matrices.ts` — asserted source matrices; import-time assertions fail the build if counts drift:
  - `NUMERIC_CLIP_PROPERTIES` (74; 27 keyframeable) → `clip.set_*`, `clip.nudge_*`, `clip.reset_*`
  - `KEYFRAME_PROPERTIES` (27) → `keyframe.set_*`, `remove_*`, `clear_*`, `shift_*`, `scale_values_*`, `ease_*`
  - `ENUM_CLIP_PROPERTIES` (22) → `clip.set_*` enum setters
  - `XFADE_TRANSITIONS` (56) → `transition.apply_<name>` / `transition.clear_<name>`
  - `AUDIO_TRACK_PROPERTIES` (20) → `audio.set_*`, `audio.nudge_*`, `audio.reset_*`
  - `CAPTION_STYLE_NUMERIC_PROPERTIES` (20) → `captions.set_*`, `captions.nudge_*`, `captions.reset_*`
  - `PRESET_TOOL_SLUGS` (6) → `presets.export_*`, `presets.check_captions_*`, `presets.audit_*`
- `json-schema.ts` — schema builder `obj()` / `s` (string, int, num, bool, enum, arr, obj, literal, etc.), validator and default applier.
- `registry.ts` — `ToolRegistry`: `register`, `registerAll`, `resolve`, `get`, `list`, `search` (term scoring over name, title, summary, tags, domain, optional filters), `domainListing`, `counts` (by domain/profile/side effect), and visibility rules.
- `tools/*.ts` — hand-written tools (`project`, `system`, `media`, `captions` extras, `assets`, `workflows`, `presets` extras, `admin`) and matrix generators (`clip-properties`, `transitions`, `audio`). Totals: **855** tools; profiles `readonly` 71 / `editor` 773 / `admin` 11; side effects `none` 72 / `filesystem` 34 / `project` 749.

Domain counts: `clip` 290, `keyframe` 170, `transition` 119, `captions` 82, `audio` 79, `presets` 22, `media` 21, `assets` 12, `workflows` 11, `track` 8, `project` 7, `admin` 7, `sequence` 6, `timecode` 6, `checkpoint` 5, `marker` 4, `system` 4, `recovery` 2.

## Editor adapter (`src/adapter/`)

`EditorAdapter` (`types.ts`):

```ts
interface EditorAdapter {
  getProjectGraph(): Promise<ProjectGraph>;
  getRevision(): Promise<number>;
  applyPatch(patch: EditorPatch | EditorPatch[], options?: ApplyPatchOptions): Promise<ApplyPatchResult>;
  rollback(checkpointId: string, options?: { expectedRevision?: number }): Promise<RollbackResult>;
  kind?: 'local' | 'http-bridge' | string;
  health?(): Promise<AdapterHealth>;
  listCheckpoints?(): Promise<CheckpointInfo[]>;
  createCheckpoint?(label?: string, options?: { expectedRevision?: number }): Promise<CheckpointInfo>;
  undo?(options?: { expectedRevision?: number }): Promise<RollbackResult>;
  redo?(options?: { expectedRevision?: number }): Promise<RollbackResult>;
  dryRun?(patch: EditorPatch | EditorPatch[], options?: { expectedRevision?: number }): Promise<DryRunResult>;
}
```

`ProjectGraph` holds `schema_version`, `project_id`, `name`, `revision`, `settings`, `active_sequence_id`, `sequences` (tracks of clips with properties, keyframes, effects; markers; transitions; in/out points), `caption_tracks`, and `created_at` / `updated_at`.

`EditorPatch` is a discriminated union of **39 operations**:

- `project.update_settings`
- `sequence.create`, `sequence.update`, `sequence.delete`, `sequence.activate`, `sequence.duplicate`, `sequence.set_in_out`
- `track.add`, `track.update`, `track.remove`, `track.set_property`
- `clip.add`, `clip.update`, `clip.remove`, `clip.move`, `clip.trim`, `clip.split`, `clip.set_speed`, `clip.set_duration`, `clip.ripple_delete`, `clip.link_proxy`, `clip.set_property`, `clip.nudge_property`, `clip.reset_property`, `clip.add_effect`, `clip.remove_effect`
- `keyframe.set`, `keyframe.remove`, `keyframe.clear`, `keyframe.shift`, `keyframe.scale_values`, `keyframe.ease`
- `marker.add`, `marker.remove`
- `transition.apply`, `transition.remove`
- `caption.replace`, `caption.style`
- `media.relink`

Semantics (clip-local keyframe seconds, normalized position/scale conventions, transition upsert by clip pair, `clip.ripple_delete` by clip id or by `start_sec`/`end_sec`, `media.relink` by `old_path`/`new_path`, `caption.replace` creating the per-sequence caption track when missing) are enforced in `LocalEditorAdapter` and exercised by the adapter tests.

### `LocalEditorAdapter` (`local-adapter.ts`)

- File-backed store (`VIZPEX_PROJECT_STORE`, default `~/.vizpex-mcp/project.json`), created with a default sequence and video/audio/caption tracks on first use.
- `applyPatch` pipeline: normalize to array → idempotency lookup (200 entries / 1 hour, fingerprint = SHA-256 of patches + source; same key + fingerprint returns stored result with `replayed: true`; different fingerprint → `IDEMPOTENCY_KEY_REUSED`) → `expected_revision` check (`REVISION_CONFLICT` with expected/actual) → apply all patches atomically on a clone → revision + 1 → push automatic undo checkpoint → persist atomically → return `ApplyPatchResult` (`ok`, `revision`, `applied`, `operations`, `checkpoint_id`, `replayed`, `dry_run`).
- `rollback` restores a named or automatic checkpoint (admin/undo paths), `undo` / `redo` walk the history stacks, `dryRun` validates and simulates without writing, `createCheckpoint` / `listCheckpoints` expose named checkpoints. Automatic history is capped to bound file growth.
- Every operation validates ids and payloads (`PatchInvalidError`) before any mutation, so a failing batch leaves the graph untouched.

### `HttpEditorAdapter` (`http-adapter.ts`)

See [`EDITOR_BRIDGE.md`](EDITOR_BRIDGE.md). Summary: REST calls to `VIZPEX_EDITOR_BRIDGE_URL` (default `http://127.0.0.1:51847`), optional bearer token, 10 s read timeout / 60 s mutation timeout, WebSocket `/ws` revision events with exponential-backoff reconnect, and strict mapping of bridge failures: 409 `REVISION_CONFLICT` → `RevisionConflictError`, other 4xx → definitive rejection, 5xx / timeouts / malformed success payloads → `UncertainOutcomeError`.

`createEditorAdapter(config)` selects the implementation from `VIZPEX_ADAPTER` (`local` default, `bridge`).

## Media stack (`src/media/`)

- `process.ts` — `runProcess(file, args, { cwd, timeoutMs, maxBufferBytes, env })` spawns with `shell: false`, streams stdout/stderr with byte caps (default 32 MB; renders 256 MB), kills the process group on timeout, and returns `{ code, stdout, stderr, durationMs, timedOut }` or throws a structured error. `runJsonProcess` parses JSON stdout from helper scripts.
- `ffprobe.ts` — `probeMedia()` parses `ffprobe -print_format json -show_format -show_streams` into typed `MediaProbe` (duration, size, bitrate, format, video/audio stream descriptors, rotation, fps).
- `ffmpeg-runner.ts` — `FFmpegRunner` with `runRaw`, `checkAvailability`, `probe`, `generateProxy`, `transcode`, `normalizeMedia`, `normalizeAudioToWav`, `extractFrame`, `contactSheet`, `analyzeLoudness` (EBU R128), `normalizeLoudness` (single-pass or two-pass `loudnorm`), `exportWithPreset`, `burnSubtitles`, `detectSilence`, `detectSceneCuts`, `xfade`, `verifyFile` (decode check + probe + loudness), plus the `checkFFmpegAvailability` helper. Multi-frame extraction, waveform images and ProRes 4444 alpha renders are composed in `src/registry/tools/media.ts` from these primitives and direct argument-array calls.
- `timecode.ts` — `parseFrameRate`, `framesToSeconds`, `secondsToFrames`, `formatTimecode`, `parseTimecode`, `timecodeToSeconds`, `secondsToTimecode`, `formatClock` (constant and drop-frame rates); the `timecode.*` tools wrap them (`to_frames`, `from_frames`, `seconds_to_timecode`, `timecode_to_seconds`, `info`, `convert`).
- `captions.ts` — `parseSrt`, `parseVtt`, `parseSubtitles`, `toSrt`, `toVtt`, `toAss`, `shiftCues`, timestamp formatters, `stripCaptionMarkup` and `SubtitleParseError`. Word-timing, reflow, CPS/WPM lint and cue transforms live in the caption tools and `src/presets/compliance.ts`.

## Presets & compliance (`src/presets/`)

`presets.ts` defines six immutable `DeliveryPreset` objects (id, label, platform, aspect, width/height, fps options, safe area, video/audio/caption/compliance/delivery specs). `resolvePresetId` accepts aliases (`reels`, `tiktok`, `shorts`, `youtube`, `square`, `netflix`, `bbc`, `dcmp`, …). `safeRectForPreset`, `safeRectPixels`, `isRectInsideSafeArea` convert percentage safe areas into pixel rectangles.

`compliance.ts` implements deterministic checks:

- `lintCaptions(cues, { preset, style, shotChangesSec, maxCpsOverride, minWpmOverride, maxWpmOverride })` → errors/warnings with codes such as `cue.too_fast` (CPS), `cue.wpm_high` / `cue.wpm_low`, `cue.too_many_lines`, `cue.line_too_long`, `cue.too_many_words`, `cue.duration_short`, `cue.duration_long`, `cue.gap_short`, `cue.overlap`, `cue.missing_speaker_id`, `cue.missing_non_speech_description`, plus contrast/legibility checks for broadcast/accessible presets.
- `checkLoudness(integratedLufs, truePeakDb, presetId)` → compliance result with tolerance and true-peak checks.
- Preset export helpers combine scaling/padding, fps conversion, x264/ProRes encoding, optional subtitle burn-in and two-pass loudnorm, then `verifyFile` checks decodability, duration and loudness.

## Safety (`src/safety/`)

- `recovery.ts` — `RecoveryManager` persisted to `<stateDir>/recovery.json`: `record(...)` creates a pending entry with a random `rcv_…` token, `status()` hides full tokens behind hints, `acknowledge(token, note?)` consumes the token once (timing-safe compare, optional revision comparison), `getPending()`, `hasPending()`. `blocked` is true while any record is pending.
- `audit.ts` — timeline auditor: sequence resolution, preset checks (resolution/aspect/fps warnings, safe-area placement for caption tracks and title clips, caption lint, gap detection over threshold, clip overlaps, missing media files, track sanity, caption style checks), returns `{ ok, sequence_id, preset_id, summary: { errors, warnings, info }, issues, metrics }`. Used by `vizpex.audit_timeline` and `get_state_snapshot({ include_audit: true })`.
- `snapshot.ts` — `buildStateSnapshot(graph, …)` compacts sequences, tracks, clip counts, duration, caption stats, revision and active sequence for fast polling.
- `connection.ts` — `verifyConnection(gateway)` aggregates adapter health, project identity/revision, FFmpeg + ffprobe availability, the Python interpreter version, registry counts, recovery status and the asset root, returning `ready`, `checks[]`, `warnings[]` and per-component details.

## Assets (`src/assets/`)

`schema.ts` holds the canonical 12 top folders and 30 leaf folders (29 content + `99_Normalized_Cache`), asset kinds, extensions, manifest v2.0 and catalog validators. `manifest.ts` implements `AssetLibrary` (`load`, `reload`, `search`, `searchCatalog`, `getEntry`, `stats`, `sfxPeakOffset`, `suggestPlacement`), ranked keyword search with field weights, kind/duration/folder filters and SFX peak alignment queries. See [`ASSETS.md`](ASSETS.md).

## Workflows (`src/workflows/refclone.ts`)

`RefCloneManager` persists one JSON session per id under `<stateDir>/refclone/<sessionId>/session.json` with an `artifacts/` folder for diff sheets. It implements `create`, `analyze` (Phase A: FFmpeg probe/cut detection, optional `deep_ref_analyze.py`, optional transcript), `plan` (Phase B: `buildRoutingPlan`), `applyPlan` (atomic editor patches with `expected_revision`), `setOutput`, `diffPass` (Phase C: `make_diff_sheet.py` with FFmpeg fallback, exactly six timestamps, max three passes), `status`, `get`, `list`, `abort`. `describeNextStep(session)` returns the exact next tool and instruction. See [`WORKFLOWS.md`](WORKFLOWS.md).

## Transports (`src/gateway/http.ts`, `src/gateway/oauth.ts`, `src/cli.ts`)

- **stdio** — `StdioServerTransport`; logs go to stderr only.
- **Streamable HTTP** — Express 5 app created by `createHttpApp(gateway, config, options)`:
  - public `GET /health`, landing page `GET /`, `GET /consent`, `POST /consent/decision`;
  - SDK `mcpAuthRouter` routes (`/authorize`, `/token`, `/register`, `/revoke`, well-known metadata);
  - bearer-protected `POST/GET/DELETE /mcp` with stateful `StreamableHTTPServerTransport` sessions keyed by `Mcp-Session-Id`; each session gets its own `createVizpexServer(gateway)`.
  - Security headers and JSON error handler; body limit 8 MB.
  - OAuth 2.1 + PKCE provider (`VizpexOAuthProvider`) persisted to `<stateDir>/oauth.json` as SHA-256 hashes only.
- `startHttpServer` binds the port (supports `0` for an ephemeral port), rebuilds the app with the final port so metadata URLs are correct, and returns `{ server, app, host, port, publicUrl, mcpUrl, close }`.

## Prompts & resources (`src/prompts/`)

`resources.ts` registers the static resource catalog (13 URIs) and four RFC 6570 templates, and resolves each URI into JSON content (server info, capabilities, safety rules, project state/graph, presets, caption style defaults, asset layout/catalog, registry domains, reference-clone spec, Remotion compositions, editor bridge contract, tool details, asset entries, refclone sessions). `prompts.ts` defines 14 guided prompts; each returns a single user message with step-by-step instructions, exact tool names, preset rules and resource URIs.

## Remotion studio (`remotion-studio/`)

A separate Remotion 4 project with four compositions (`HookAndCTACard`, `KineticCaptions`, `LayeredSubjectScene`, `SpringCameraShowcase`) built from reusable components (`SpringCameraRig` + `ParallaxLayer`, `KineticCaptions`, `LayeredSubjectScene`, `HookAndCTACard`) and pure helpers (`lib/anim.ts`, `lib/theme.ts`, `lib/stage.ts`, `lib/image.ts`). `scripts/render.mjs` bundles the project with `@remotion/bundler`, selects a composition with metadata-aware `calculateMetadata`, and renders stills or videos via `@remotion/renderer`. It is invoked by the user or agent (outside the MCP process) with composition props from the Phase B `remotion_render_queue`.

## Extension points

- **Add a tool**: create a `tool('vizpex.<domain>.<action>', { … })` in `src/registry/tools/`, export it from `tools/index.ts`, and add tests. Project mutations get `expected_revision` automatically.
- **Add a clip property**: append to the relevant matrix in `src/registry/matrices.ts`; the matching `clip.*` / `keyframe.*` tools are generated.
- **Add an adapter**: implement `EditorAdapter` and register it in `src/adapter/factory.ts`. Prefer returning `UncertainOutcomeError` whenever a mutation's outcome is not provably known.
- **Add a preset**: extend `PRESET_IDS`, the preset table, aliases and `src/registry/tools/presets.ts`; add compliance fixtures.
- **Add a Remotion composition**: register it in `remotion-studio/src/Root.tsx` with `calculateMetadata={makeStageCalculator(...)}` and add it to `vizpex://remotion/compositions`.
