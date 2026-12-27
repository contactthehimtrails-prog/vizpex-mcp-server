# Vizpex MCP Server

**Local-first, vendor-neutral video editing for AI agents.** Vizpex MCP Server exposes exactly **5 always-on MCP tools** in front of a deduplicated registry of **855 namespaced editing tools** (`vizpex.<domain>.<action>`), backed by a local FFmpeg/ffprobe media engine, optional faster-whisper transcription, local ONNX cutouts, a Remotion motion-graphics studio, a 30-leaf-folder asset library, six delivery/compliance presets (Reels/TikTok/Shorts, YouTube, Square, Netflix, BBC, DCMP) and the mandatory **`reference-clone-master v2`** workflow.

Everything runs on your machine. No paid APIs, no cloud render, no uploads — and no upstream editor branding in tool names, prompts or binaries.

```
@vizpex/mcp-server   ·   CLI: vizpex-mcp   ·   MCP: stdio + Streamable HTTP (OAuth 2.1 + PKCE)   ·   MIT
```

---

## Table of contents

1. [Highlights](#highlights)
2. [Architecture](#architecture)
3. [Requirements](#requirements)
4. [Quick start](#quick-start)
5. [The 5 always-on tools](#the-5-always-on-tools)
6. [Tool registry & capability profiles](#tool-registry--capability-profiles)
7. [Client configuration](#client-configuration)
8. [Streamable HTTP + OAuth 2.1 + PKCE](#streamable-http--oauth-21--pkce)
9. [Delivery presets](#delivery-presets)
10. [reference-clone-master v2](#reference-clone-master-v2)
11. [Asset library](#asset-library)
12. [Local media helpers (Python scripts)](#local-media-helpers-python-scripts)
13. [Remotion studio](#remotion-studio)
14. [MCP resources & guided prompts](#mcp-resources--guided-prompts)
15. [Security & safety model](#security--safety-model)
16. [Packaging: MCPB, Claude plugin, Agent Skill](#packaging-mcpb-claude-plugin-agent-skill)
17. [Environment variables](#environment-variables)
18. [Development & verification](#development--verification)
19. [Project layout](#project-layout)
20. [License & third-party notices](#license--third-party-notices)

---

## Highlights

- **Five-tool surface, 800+ capabilities.** Clients always see `vizpex.verify_connection`, `vizpex.get_state_snapshot`, `vizpex.audit_timeline`, `vizpex.search_tools` and `vizpex.invoke_tool`. Agents search the registry, then invoke any domain tool with validated arguments.
- **Deduplicated registry.** **855** tools across **18 domains** (17 visible in the default `editor` profile + `admin`), built from explicit generation matrices and asserted unique at import time.
- **Capability profiles.** `readonly` (71 tools) · `editor` (773, default) · `admin` (11, requires `VIZPEX_PROFILE=admin` **and** `VIZPEX_ALLOW_ADMIN=1`). Effective profile is always the minimum of the server configuration and the caller's requested profile.
- **Safe mutations by construction.** Every project-mutating tool requires `expected_revision`; the gateway validates it against the live graph, applies an idempotent patch, reads back the result, and records an automatic undo checkpoint. Uncertain host outcomes block dependent edits behind an acknowledgement token.
- **Transport-agnostic editor adapter.** `EditorAdapter` (`getProjectGraph`, `getRevision`, `applyPatch`, `rollback`, plus optional `dryRun`/`undo`/`redo`/checkpoints) ships with a local file-backed store and an HTTP + WebSocket bridge client. No editor required to start.
- **Local media stack.** FFmpeg/ffprobe probing and rendering with argument-array spawning and explicit timeouts; faster-whisper transcription (SRT/VTT/JSON); Pillow/rembg/OpenCV helpers for diff sheets, colour matching and subject cutouts.
- **Reference-clone-master v2.** Phase A deep reference analysis → Phase B hybrid routing (Remotion compositions vs. editor patches) → Phase C three side-by-side visual diff passes (`visual_diff.jpg`, LEFT = reference, RIGHT = output, six timestamps each).
- **Delivery presets baked in.** Safe areas and caption limits, `-27 LKFS` / `-2 dBTP` Netflix-style audio limits, `-23 LUFS` / 160–180 WPM BBC-style limits, DCMP-style accessibility caption rules, plus a compliance auditor (`vizpex.audit_timeline`).
- **Zero paid APIs by default.** External stock providers (Pexels, Pixabay, Freesound, Unsplash) are optional and only active when their API key is set.
- **Universal client support.** Claude Desktop (`.mcpb` bundle), Claude Code plugin + Agent Skill, Cursor, OpenCode, Codex and any MCP client over stdio or Streamable HTTP.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ MCP clients: Claude Desktop · Claude Code · Cursor · OpenCode · Codex · HTTP │
└──────────────────────────────────┬───────────────────────────────────────────┘
                                   │ stdio  or  Streamable HTTP /mcp (OAuth 2.1 + PKCE)
┌──────────────────────────────────▼───────────────────────────────────────────┐
│ src/server.ts — McpServer with exactly 5 always-on tools                     │
│   verify_connection · get_state_snapshot · audit_timeline · search_tools ·   │
│   invoke_tool          + 13 resources, 4 resource templates, 14 prompts      │
└──────────────────────────────────┬───────────────────────────────────────────┘
┌──────────────────────────────────▼───────────────────────────────────────────┐
│ src/gateway/gateway.ts — VizpexGateway                                       │
│   resolve tool → profile gate → recovery gate → expected_revision guard →    │
│   JSON-Schema validation → defaults → idempotency key → handler →            │
│   recovery record on uncertain outcome → post-edit readback verification     │
└───────┬───────────────────┬──────────────────┬─────────────────┬─────────────┘
        │                   │                  │                 │
┌───────▼────────┐ ┌────────▼────────┐ ┌───────▼───────┐ ┌───────▼────────────┐
│ registry/      │ │ safety/         │ │ adapter/      │ │ workflows/ media/  │
│ 855 tools      │ │ recovery ledger │ │ LocalEditor-  │ │ RefCloneManager    │
│ 18 domains     │ │ audit engine    │ │ Adapter       │ │ FFmpeg runner      │
│ 3 profiles     │ │ snapshot        │ │ HttpEditor-   │ │ timecode/captions  │
│ matrices       │ │ connection      │ │ Adapter (WS)  │ │ presets/ assets/   │
└────────────────┘ └─────────────────┘ └───────────────┘ └────────────────────┘
        │                                                        │
┌───────▼────────────────────────────────────────────────────────▼────────────┐
│ Local tooling: FFmpeg/ffprobe · Python helpers (faster-whisper, Pillow,      │
│ rembg, OpenCV, PySceneDetect) · Remotion studio · 30-folder asset library    │
│ (assets_manifest.json v2.0 · 97-entry catalog · mogrt/plugin registries)     │
└──────────────────────────────────────────────────────────────────────────────┘
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full layer-by-layer reference.

---

## Requirements

| Component | Required | Notes |
| --- | --- | --- |
| Node.js | **≥ 20** | CI covers Node 20 and 22 on Ubuntu, Windows and macOS. |
| FFmpeg + ffprobe | Recommended | Needed for probing, rendering, waveform/energy analysis, frame extraction. Override paths with `VIZPEX_FFMPEG` / `VIZPEX_FFPROBE`. |
| Python | ≥ 3.9 (optional) | Helper scripts run on the standard library + FFmpeg. Optional extras (`scripts/requirements.txt`) unlock transcription, diff sheets, colour previews and cutouts. |
| Remotion studio | Optional | `cd remotion-studio && npm install` for motion graphics (`HookAndCTACard`, `KineticCaptions`, `LayeredSubjectScene`, `SpringCameraShowcase`). |

The MCP server starts and serves all 855 tools with **Node only**; media tools report a clear `*_NOT_FOUND` / `DEPENDENCY_MISSING` error when a local binary or library is absent.

---

## Quick start

```bash
# 1. Install dependencies and build
npm install
npm run build

# 2. Optional: sanity-check your environment (adapter, FFmpeg, Python, registry)
node dist/cli.js doctor

# 3. Run over stdio (default) — logs go to stderr only so stdout stays clean MCP
node dist/cli.js stdio
# or, once installed / linked:
npx -y @vizpex/mcp-server@latest stdio

# 4. Or run the Streamable HTTP server with OAuth 2.1 + PKCE
node dist/cli.js http --host 127.0.0.1 --port 8787
```

Useful CLI commands (binary `vizpex-mcp`):

```text
vizpex-mcp [stdio] [--profile readonly|editor|admin]
vizpex-mcp http [--host 127.0.0.1] [--port 8787] [--public-url <url>] [--no-auth] [--profile ...]
vizpex-mcp doctor [--json]
vizpex-mcp tools [--domain <domain>] [--search <query>] [--limit <n>] [--with-schema] [--json]
vizpex-mcp prompts [--json]
vizpex-mcp resources [--json]
vizpex-mcp version [--json]
vizpex-mcp help
```

`--profile` (or `--readonly` / `--admin`) overrides `VIZPEX_PROFILE` for that run. `--admin` still requires `VIZPEX_ALLOW_ADMIN=1` in the environment. `--no-auth` is refused on non-loopback hosts unless `VIZPEX_ALLOW_INSECURE_HTTP=1`.

Try the registry without a client:

```bash
node dist/cli.js tools --search "xfade" --limit 5
node dist/cli.js tools --domain captions --limit 10
node dist/cli.js tools --search "reference clone" --with-schema
```

---

## The 5 always-on tools

Every client sees exactly these five tools (the registry is reachable through `search_tools` + `invoke_tool`).

| Tool | Arguments | What it does |
| --- | --- | --- |
| `vizpex.verify_connection` | – | Checks adapter health, FFmpeg/ffprobe, Python, Remotion studio, registry counts, recovery ledger, asset library and profile gating. Returns `ready` plus per-check details. Call this first. |
| `vizpex.get_state_snapshot` | `include_graph?`, `include_audit?` | Returns revision, active sequence summary, track/clip counts, project summary, pending recovery operation (if any), registry summary, asset catalog summary and optional timeline audit. |
| `vizpex.audit_timeline` | `sequence_id?`, `preset?`, `check_media_exists?`, `max_issues?`, `gap_threshold_sec?`, `skip_captions?` | Audits a sequence against a delivery preset: safe areas, caption rules (words/line, line length, reading speed, reading speed for kids, speaker IDs / non-speech descriptions for DCMP), audio targets, gaps, overlaps, missing media, track sanity. |
| `vizpex.search_tools` | `query?`, `domain?`, `category?`, `side_effect?`, `limit?`, `include_schema?` | Ranked search over the registry, scoped to the effective capability profile. Returns tool metadata, required arguments, domain directory and profile. Use `include_schema: true` (or `vizpex://tool/{name}`) for the JSON Schema. |
| `vizpex.invoke_tool` | `tool`, `arguments?`, `idempotency_key?`, `profile?`, `client?` | Invokes any domain tool after gateway checks: profile gate, recovery gate, `expected_revision`, schema validation, defaults, idempotency, uncertain-outcome recording, post-edit readback. Returns `{ ok, tool, data?, revision?, post_edit_readback?, recovery?, error? }`. |

### Example: search → schema → invoke

```json
// 1) vizpex.search_tools
{ "query": "caption replace", "limit": 3, "include_schema": false }

// 2) vizpex.invoke_tool — reading is always safe
{ "tool": "vizpex.project.get_graph", "arguments": {} }

// 3) vizpex.invoke_tool — mutations need the current revision
{
  "tool": "vizpex.captions.replace_cues",
  "arguments": {
    "expected_revision": 7,
    "sequence_id": "seq_main",
    "cues": [
      { "start_sec": 0.0, "end_sec": 1.6, "text": "Most videos lose viewers" },
      { "start_sec": 1.6, "end_sec": 3.2, "text": "in the first three seconds" }
    ]
  }
}
```

Error responses are structured: `{ ok: false, error: { code, message, details? } }` with stable codes such as `TOOL_NOT_FOUND`, `CAPABILITY_DENIED`, `EXPECTED_REVISION_REQUIRED` (includes `details.current_revision`), `REVISION_CONFLICT`, `INVALID_ARGUMENTS` (includes `details.issues`), `HOST_RECOVERY_REQUIRED`, `READBACK_MISMATCH`, `IDEMPOTENCY_KEY_REUSED`.

---

## Tool registry & capability profiles

| Metric | Value |
| --- | --- |
| Total tools | **855** |
| Domains | **18** (`admin`, `assets`, `audio`, `captions`, `checkpoint`, `clip`, `keyframe`, `marker`, `media`, `presets`, `project`, `recovery`, `sequence`, `system`, `timecode`, `track`, `transition`, `workflows`) |
| By profile | `readonly` **71** · `editor` **773** · `admin` **11** |
| By side effect | `none` **72** · `filesystem` **34** · `project` **749** |

Naming is always `vizpex.<domain>.<action>` (for example `vizpex.clip.add`, `vizpex.clip.trim`, `vizpex.keyframe.set`, `vizpex.transition.apply`, `vizpex.audio.set_gain`, `vizpex.captions.replace_cues`, `vizpex.captions.transcribe`, `vizpex.media.export_preset`, `vizpex.workflows.refclone.start`). Some workflow tools use an extra sub-namespace, such as `vizpex.workflows.refclone.diff_pass`.

Registry generation uses asserted matrices (`src/registry/matrices.ts`):

- **74** numeric clip properties (27 of them keyframeable) → `clip.set`, `clip.nudge`, `clip.reset`, `keyframe.set/remove/clear/shift/ease/scale_values`, …
- **22** enum clip properties → `clip.set_*` tools.
- **56** cross-dissolve / xfade transitions → `transition.apply_xfade_*` and preset helpers.
- **20** audio track properties, **20** caption style numeric properties, **6** preset-scoped tools.

### Capability profiles

| Profile | Tools | How to select | Notes |
| --- | --- | --- | --- |
| `readonly` | 71 | `VIZPEX_PROFILE=readonly`, `--readonly`, or `profile: "readonly"` on `invoke_tool` | Reads, audits, snapshots, registry discovery, dry-runs. No mutations. |
| `editor` (default) | 773 | `VIZPEX_PROFILE=editor` or default | Full editing surface: project, sequences, clips, keyframes, transitions, audio, captions, assets, media renders, workflows, checkpoints. |
| `admin` | 11 | `VIZPEX_PROFILE=admin` **and** `VIZPEX_ALLOW_ADMIN=1` (or `--admin` + env) | System/admin tools. Without the env flag, admin tools are not listed and are denied with `CAPABILITY_DENIED`. |

Callers may *lower* their profile per call (`invoke_tool` with `profile: "readonly"`), never raise it. `search_tools` only returns tools invokable under the effective profile.

### Discovery without MCP

- `vizpex://registry/domains` — domain directory with counts.
- `vizpex://tool/{name}` — full schema + metadata for one tool.
- `vizpex-mcp tools --domain clip --limit 20 --with-schema`.

---

## Client configuration

All clients below launch the server over **stdio** using `npx` (no global install needed). If you prefer a local checkout, replace the command with `node /absolute/path/to/vizpex-mcp-server/dist/cli.js stdio`.

### Claude Desktop

**Option A — one-click desktop bundle (recommended):** install `release-artifacts/vizpex-mcp-server-1.0.0.mcpb` (built with `npm run build:artifacts`) via **Settings → Extensions → Advanced settings → Install Extension…** (or double-click the file). The bundle ships the compiled server, production `node_modules`, Python helpers and asset schemas.

**Option B — manual config** — edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "vizpex": {
      "command": "npx",
      "args": ["-y", "@vizpex/mcp-server@latest", "stdio"],
      "env": {
        "VIZPEX_PROFILE": "editor",
        "VIZPEX_ADAPTER": "local",
        "VIZPEX_ASSET_ROOT": "/Users/you/VizpexAssets"
      }
    }
  }
}
```

Restart Claude Desktop after editing. The server exposes 5 tools, 13 resources (+4 templates) and 14 prompts.

### Claude Code

```bash
# Register as a user-scope MCP server
claude mcp add vizpex --scope user \
  -e VIZPEX_PROFILE=editor \
  -e VIZPEX_ADAPTER=local \
  -- npx -y @vizpex/mcp-server@latest stdio

claude mcp list
```

Or use the repo's `.mcp.json` by running Claude Code from the repository root (approve the project MCP server when prompted).

**Plugin + Agent Skill.** This repository ships a Claude Code plugin (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`) and the `vizpex-editor` Agent Skill (`skills/vizpex-editor/SKILL.md`):

```bash
# Try the plugin from a local checkout
claude --plugin-dir /path/to/vizpex-mcp-server

# Or add this repo as a plugin marketplace, then install
# (inside Claude Code)
/plugin marketplace add /path/to/vizpex-mcp-server
/plugin install vizpex@vizpex
```

The plugin registers the MCP server automatically (via `.mcp.json`, running `npx -y @vizpex/mcp-server@latest stdio`) and loads the `vizpex-editor` skill, which teaches Claude Code the reference-clone-master v2 workflow, caption/colour/audio passes and delivery QA. Prebuilt archives are written to `release-artifacts/` by `npm run build:plugin`.

### Cursor

Create `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` for all projects):

```json
{
  "mcpServers": {
    "vizpex": {
      "command": "npx",
      "args": ["-y", "@vizpex/mcp-server@latest", "stdio"],
      "env": {
        "VIZPEX_PROFILE": "editor",
        "VIZPEX_ADAPTER": "local"
      }
    }
  }
}
```

Open **Cursor Settings → MCP** and confirm `vizpex` shows 5 tools. Use Agent mode to let Cursor call them.

### OpenCode

Add to `opencode.json` (project root) or `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "vizpex": {
      "type": "local",
      "command": ["npx", "-y", "@vizpex/mcp-server@latest", "stdio"],
      "enabled": true,
      "environment": {
        "VIZPEX_PROFILE": "editor",
        "VIZPEX_ADAPTER": "local",
        "VIZPEX_ASSET_ROOT": "/Users/you/VizpexAssets"
      }
    }
  }
}
```

To use a remote Streamable HTTP server instead:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "vizpex": {
      "type": "remote",
      "url": "http://127.0.0.1:8787/mcp",
      "enabled": true
    }
  }
}
```

OpenCode performs the OAuth 2.1 + PKCE flow when the server requires authorization.

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.vizpex]
command = "npx"
args = ["-y", "@vizpex/mcp-server@latest", "stdio"]

[mcp_servers.vizpex.env]
VIZPEX_PROFILE = "editor"
VIZPEX_ADAPTER = "local"
```

Or via the CLI:

```bash
codex mcp add vizpex \
  --env VIZPEX_PROFILE=editor \
  --env VIZPEX_ADAPTER=local \
  -- npx -y @vizpex/mcp-server@latest stdio

codex mcp list
```

### Generic stdio / Streamable HTTP

- **stdio:** spawn `<command> ["stdio"]`; JSON-RPC over stdin/stdout (logs go to stderr).
- **Streamable HTTP:** `POST/GET/DELETE http://127.0.0.1:8787/mcp` with `Authorization: Bearer <token>`; discovery documents at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
- **Resources:** `resources/list`, `resources/read`, `resources/templates/list`. **Prompts:** `prompts/list`, `prompts/get`.

---

## Streamable HTTP + OAuth 2.1 + PKCE

```bash
# Local loopback (default): http://127.0.0.1:8787/mcp, OAuth auth enabled
VIZPEX_OAUTH_PASSWORD="choose-a-password" node dist/cli.js http --port 8787

# Behind an HTTPS reverse proxy
node dist/cli.js http --host 0.0.0.0 --port 8787 --public-url https://mcp.example.com
```

- **Auth is on by default.** OAuth 2.1 authorization-code flow with PKCE (`S256`, `skipLocalPkceValidation = false`), dynamic client registration, scopes `vizpex`, refresh-token rotation and reuse detection.
- **Consent page.** `/authorize` redirects to `/consent?id=…`; approving returns the authorization code to the client's redirect URI. Denying redirects with `error=access_denied`. Set `VIZPEX_OAUTH_PASSWORD` to require a password on the consent page (timing-safe compare). `VIZPEX_OAUTH_AUTO_APPROVE=1` skips the consent page for local development only.
- **Persistent, hashed state.** OAuth codes and tokens are stored as SHA-256 hashes in `<VIZPEX_STATE_DIR>/oauth.json` — raw tokens never touch disk.
- **Sessions.** Each `initialize` creates a `StreamableHTTPServerTransport` session keyed by the `Mcp-Session-Id` header; `DELETE /mcp` ends a session. Sessions get their own MCP server instance bound to the shared gateway.
- **Safety rails.** Auth cannot be disabled on a non-loopback host unless `VIZPEX_ALLOW_INSECURE_HTTP=1` is explicitly set. OAuth on a non-loopback host requires `VIZPEX_PUBLIC_URL` (https). `allowedHosts` is pinned to the public host plus loopback.
- **Endpoints:** `POST/GET/DELETE /mcp`, `GET /health` (public), `GET /` (landing page), `GET /consent`, `POST /consent/decision`, plus SDK `mcpAuthRouter` routes (`/authorize`, `/token`, `/register`, `/revoke`, `/.well-known/*`).
- **Tokens:** `VIZPEX_OAUTH_ACCESS_TOKEN_TTL_SEC` (default 3600), `VIZPEX_OAUTH_REFRESH_TOKEN_TTL_SEC` (default 2592000).

```bash
# Register a client and walk the flow with curl
curl -s http://127.0.0.1:8787/.well-known/oauth-protected-resource
curl -s http://127.0.0.1:8787/.well-known/oauth-authorization-server

# Health check
curl -s http://127.0.0.1:8787/health

# Unauthenticated /mcp is rejected with 401 + WWW-Authenticate resource_metadata
curl -s -i -X POST http://127.0.0.1:8787/mcp -H 'Content-Type: application/json' -d '{}' | head -12
```

---

## Delivery presets

Six presets ship in `src/presets/presets.ts` and are exposed as `vizpex://presets`, `vizpex://presets/{presetId}`, the read-only tools `vizpex.system.list_presets` / `vizpex.system.get_preset`, the preset-scoped `vizpex.presets.*` tools (export, caption check, audit) and the `preset` argument of `vizpex.audit_timeline`.

| Preset id | Format (default) | Key rules enforced by the auditor |
| --- | --- | --- |
| `social.reels_tiktok_shorts` | 1080×1920 · 9:16 · 30 fps | Clear zones: **top 14%**, **bottom 22%**, **right 15%** (left 0%); captions **1–3 words per line**, single line, 24 chars/line, ≤ 35 CPS, 0.2–2.5 s per cue; audio −14 LUFS ±1 / −1 dBTP; H.264 + AAC MP4. |
| `social.youtube_landscape` | 1920×1080 · 16:9 · 30 fps (24/30/60) | 5% title-safe margin (90% safe area), captions up to 2 lines × 42 chars, ≤ 20 CPS, 0.5–7 s per cue; audio −14 LUFS ±1 / −1 dBTP; SRT/VTT sidecars. |
| `social.square_feed` | 1080×1080 · 1:1 · 30 fps | 5% action-safe margin, captions up to 2 lines × 32 chars, ≤ 8 words per cue, ≤ 20 CPS; audio −14 LUFS ±1 / −1 dBTP. |
| `broadcast.netflix` | 3840×2160 · 16:9 · 24 fps (23.976/24/25/29.97/30) | Loudness **−27 LKFS ±2 LU**, true peak **≤ −2 dBTP**; captions **max 2 lines**, **42 chars/line**, ≤ 20 CPS (17 for kids via override), 0.833–7 s per cue, ≥ 0.083 s gap, timed text; ProRes 24-bit PCM MOV. |
| `broadcast.bbc` | 1920×1080 · 16:9 · 25 fps (25/30) | Loudness **−23 LUFS ±0.5 LU**, true peak ≤ −1 dBTP; speech rate **160–180 WPM**, ≤ 17 CPS, up to 2 lines × 37 chars, ≥ 0.08 s gap; 5% title-safe margin. |
| `access.dcmp` | 1920×1080 · 16:9 (or 9:16) · 30 fps | Accessible captions: **required speaker IDs** (`HOST:`), **required bracketed non-speech descriptions** (`[door creaks]`), up to 3 lines × 32 chars, ≤ 17 CPS, 150–180 WPM, 0.8–7 s per cue, contrast/legibility checks; audio −23 LUFS ±2 / −2 dBTP. |

Each preset carries `video`, `safe_area`, `captions`, `audio`, `compliance` and `delivery` blocks; `src/presets/compliance.ts` turns audit findings into errors/warnings with fix hints (`vizpex.presets.audit`, `vizpex.presets.check_captions_*`, `vizpex.presets.export_*`).

---

## reference-clone-master v2

The mandatory workflow for cloning a reference video's pacing, structure and style. A guided prompt (`reference-clone-master`), a resource (`vizpex://workflows/reference-clone-master`) and the `vizpex.workflows.refclone.*` tools (sessions exposed at `vizpex://workflows/refclone/{sessionId}`) drive it. Sessions are persisted under `<VIZPEX_STATE_DIR>/refclone/<sessionId>/`, including every diff sheet.

Tool sequence: `vizpex.workflows.refclone.start` → `.analyze` (Phase A) → `.plan` → `.apply_plan` (Phase B) → render the output cut → `.set_output` or pass `output_video` → `.diff_pass` × 3 (Phase C) → `vizpex.workflows.export_for_preset`. `.status` always reports the exact next tool, `.get` / `.list` inspect sessions, `.abort` stops a session.

### Phase A — deep reference analysis

`vizpex.workflows.refclone.start` registers the reference (and optional goal, preset, output path). `vizpex.workflows.refclone.analyze` then runs the analysis:

- ffprobe metadata (duration, fps, resolution, codecs, audio) and FFmpeg scene-cut detection (or PySceneDetect when `deep: true` runs `scripts/deep_ref_analyze.py`).
- Shot boundaries → shots with duration, start/end, beat assignment (hook / body / cta), average RGB, brightness, motion and cut scores.
- Pacing classification, palette swatches via quantised RGB histogram, mean colour.
- EBU R128 loudness and an RMS energy profile (first audible time, energy curve).
- Optional local transcript (`transcribe: true`, faster-whisper `model`: `tiny` / `base` / `small` / `medium` / `large-v3`). No paid API is ever called.
- Rule-based creative recommendations (hook, cut rhythm, colour, audio, transcript WPM).

Output is stored on the session (`phase_a`), returned directly by `.analyze` and summarised by `.status` / `.get`.

### Phase B — hybrid routing

`vizpex.workflows.refclone.plan` builds a deterministic routing plan (`buildRoutingPlan`):

- **Remotion route:** `HookAndCTACard` (`variant: "hook"` for the hook beat), `KineticCaptions` when a transcript exists (1–3 words per page, palette-matched highlight) and `LayeredSubjectScene` for a body accent beat — each with palette-matched props and `{width, height, fps, durationInFrames}` ready for the studio's `render.mjs --props`; the hook and CTA beats use `HookAndCTACard` with `variant: "hook"` / `"cta"`.
- **Editor route:** one `clip.add` item per reference shot, heuristic transition suggestions, hook/body/CTA markers, and transcript captions when available. The source used for the clips is the reference itself, not automatically selected replacement assets.

Review the plan with the user first. `vizpex.workflows.refclone.apply_plan` requires `expected_revision` and explicit `confirm_reference_assembly: true`; this confirms use of the reference video itself. Suggested transitions are omitted unless `include_suggested_transitions: true` is explicitly chosen. The Remotion compositions are returned as `remotion_render_queue` and are **not** rendered or placed automatically.

### Phase C — 3-pass side-by-side visual diff loop

Three passes are mandatory. `vizpex.workflows.refclone.diff_pass` records one pass at a time against the rendered output cut; every pass uses **exactly 6 timestamps** (defaults: 5%, 23%, 41%, 59%, 77%, 95% of the comparable duration; override with `timestamps_sec`). Each pass writes `pass_<n>/visual_diff.jpg` (plus a latest copy at `visual_diff.jpg` inside the session artifacts folder):

- **LEFT = REFERENCE**, **RIGHT = OUTPUT**, six rows with timestamp badges and per-row metrics (mean absolute difference, colour distance, reference/output average RGB).
- `scripts/make_diff_sheet.py` (Pillow) builds the sheet when available; an FFmpeg grid fallback is built in automatically.
- Each pass records the diff sheet path, timestamps, `mean_abs_diff`, `mean_color_distance`, per-row metrics and optional reviewer `notes`. Review the sheet after every pass, render the next iteration with targeted fixes (`scripts/match_color.py` for grading, `scripts/cutout_subject.py` for cutouts, pacing/trim/caption tweaks), then run the next pass.
- A fourth pass is rejected (`DIFF_PASSES_COMPLETE`). After the third pass the session becomes `complete`; `.status` reports phase, pass count, latest diff path and next steps.

Related tools: `vizpex.workflows.export_for_preset` (preset encode + verification + loudness compliance), `vizpex.media.detect_scene_cuts`, `vizpex.media.analyze_loudness`, `vizpex.media.xfade`, `vizpex.presets.audit`.

---

## Asset library

`python3 scripts/setup_folders.py` creates the 30-leaf-folder library (default root `~/VizpexAssets`, override with `--root` or `VIZPEX_ASSET_ROOT`):

```
00_Projects/                 05_Transitions/              10_Audio/
01_BRoll/                    (12 leaves)                  (music, sfx, voice, ...)
02_Stock_Footage/            06_Textures/
03_AIGenerated/              07_SFX/                      11_Premiere_FX_Templates/
04_Overlays/                 08_Color_LUTs/               99_Normalized_Cache/ (generated, never catalogued)
   (graphics, light leaks,   09_Screenshots_References/
    film grain, ...)
```

- **30 leaf folders** — 29 content leaves + `99_Normalized_Cache` (generated cache, not catalogued).
- **`assets_manifest.json` v2.0** — written by `scripts/ingest_and_index.py`: per-asset path, kind, size, duration, width/height, fps, codec, sha256, `peak_offset_sec` for SFX/music, catalog match id, tags, source/license. Missing manifest → created empty by `setup_folders.py`.
- **97-entry catalog** (`assets-schema/catalog.json`) — b-roll, stock, AI, overlays, transitions, textures, SFX, music, LUTs, voice and more, each with folder, filename, tags and description. **20 SFX entries** carry a suggested `peak_offset_sec` that ingest compares against the detected audio peak.
- **The catalog is not a collection of media files.** A newly scaffolded library is empty. Add assets you have the rights to use, then run `ingest_and_index.py`; search and placement can only use indexed files that actually exist. Optional stock downloads require their configured provider credentials.
- **`assets-schema/mogrt_registry.json`** (9 motion-graphic templates) and **`assets-schema/premiere_plugins_registry.json`** (8 effect/plugin references) — consumed by `vizpex.assets.*` tools and resources.
- Domain tools: `vizpex.assets.search`, `vizpex.assets.get`, `vizpex.assets.list_catalog`, `vizpex.assets.ingest`, `vizpex.assets.stats`, `vizpex.assets.sfx_align`, `vizpex.assets.sfx_place_aligned`, `vizpex.assets.scaffold_folders`, `vizpex.assets.provider_status`, `vizpex.assets.fetch_stock` (env-gated providers), `vizpex.assets.reload`, `vizpex.assets.layout`.

See [`docs/ASSETS.md`](docs/ASSETS.md).

---

## Local media helpers (Python scripts)

All scripts print **one JSON object** on stdout and exit non-zero on failure. They spawn binaries with argument arrays and explicit timeouts, resolve `ffmpeg`/`ffprobe` via flags or env (`VIZPEX_FFMPEG`, `VIZPEX_FFPROBE`), and use `VIZPEX_PYTHON` as the interpreter when called from MCP tools.

| Script | Purpose | Optional deps | Example |
| --- | --- | --- | --- |
| `scripts/check_python.py` | Environment report: Python version, script compile check, FFmpeg/ffprobe, optional modules. `--strict`, `--json`. | – | `python3 scripts/check_python.py --json` |
| `scripts/setup_folders.py` | Create the 30-leaf-folder asset tree and empty manifest v2.0. `--root`, `--dry-run`. | – | `python3 scripts/setup_folders.py --root ~/VizpexAssets` |
| `scripts/ingest_and_index.py` | Scan folders, probe media, hash, match catalog, detect SFX/music peaks, write `assets_manifest.json` + `catalog_index.json`. | – | `python3 scripts/ingest_and_index.py --root ~/VizpexAssets` |
| `scripts/transcribe_media.py` | Local faster-whisper transcription → JSON + SRT + VTT with optional word timestamps. | `faster-whisper`, `numpy` | `python3 scripts/transcribe_media.py --input talk.mp4 --model small --output-srt talk.srt` |
| `scripts/deep_ref_analyze.py` | Phase A reference analysis (cuts, shots, motion, palette, loudness, energy, optional transcript, recommendations). | `scenedetect` (optional), `faster-whisper` for `--transcribe`, `Pillow` for shot colours | `python3 scripts/deep_ref_analyze.py --input ref.mp4 --out deep.json` |
| `scripts/make_diff_sheet.py` | LEFT reference / RIGHT output diff sheet (`visual_diff.jpg`) at 1–6+ timestamps with metrics. | `Pillow` | `python3 scripts/make_diff_sheet.py --reference ref.mp4 --output-video out.mp4 --out visual_diff.jpg --timestamps 0.5,1.5,2.5,3.5,4.5,5.5` |
| `scripts/match_color.py` | Colour statistics + suggested grading (exposure, contrast, saturation, temperature, tint) and optional graded preview. | `Pillow` | `python3 scripts/match_color.py --input in.png --reference ref.png --output preview.jpg` |
| `scripts/cutout_subject.py` | Subject cutout to transparent PNG (rembg U2-Net, GrabCut fallback, optional alpha matting, feather, trim). | `Pillow` + `rembg`/`onnxruntime` or `opencv-python-headless` + `numpy` | `python3 scripts/cutout_subject.py --input frame.png --output subject.png` |
| `scripts/fetch_assets_cli.py` | Env-gated stock fetch from Pexels/Pixabay/Freesound/Unsplash into a library leaf, optional re-ingest. | – (provider API key) | `PEXELS_API_KEY=… python3 scripts/fetch_assets_cli.py --provider pexels --query "office team" --count 5` |

Install the optional Python extras:

```bash
python3 -m pip install -r scripts/requirements.txt
# faster-whisper, Pillow, numpy, opencv-python-headless, rembg, onnxruntime, scenedetect
```

`faster-whisper` downloads its model from Hugging Face the first time it is used, then runs fully offline. `--model tiny|small|medium|large-v3` select the model; `VIZPEX_WHISPER_MODEL`, `VIZPEX_WHISPER_DEVICE`, `VIZPEX_WHISPER_COMPUTE_TYPE` provide defaults for `vizpex.captions.transcribe`.

---

## Remotion studio

`remotion-studio/` is a self-contained Remotion 4 project with four compositions whose ids match the Phase B routing plan:

| Composition | Description |
| --- | --- |
| `HookAndCTACard` | `variant: "hook"` opening card or `variant: "cta"` end card with spring typography, pulsing follow badge, handle pill and CTA button. |
| `KineticCaptions` | Word-by-word kinetic captions, 1–3 words per page by default, top 14% / bottom 22% / right 15% portrait safe areas, speaker badge, progress bar. |
| `LayeredSubjectScene` | Parallax hero built with `SpringCameraRig` + `ParallaxLayer`: cutout PNG or procedural silhouette, orbit rings, dot grid, glass chips and ref palette swatches. |
| `SpringCameraShowcase` | Three-card demo of the 2.5D spring camera (hold → push in → whip pan → settle) with beat HUD and `debug` camera overlay. |

```bash
cd remotion-studio
npm install
npm run typecheck
node scripts/render.mjs --list
node scripts/render.mjs --composition KineticCaptions --output out/captions.mp4
node scripts/render.mjs --composition HookAndCTACard --still --frame 45 --output out/hook.png
node scripts/render.mjs --composition HookAndCTACard --props props.json --output out/cta.mov
```

Set `VIZPEX_BROWSER_EXECUTABLE` (or `--browser-executable`) to reuse a local `chrome-headless-shell` and avoid any download. `.mp4` renders H.264, `.mov` renders ProRes 4444 with alpha, `.webm` renders VP9 with alpha. See [`remotion-studio/README.md`](remotion-studio/README.md).

---

## MCP resources & guided prompts

### Resources (13 static + 4 templates)

Static: `vizpex://server/info`, `vizpex://server/capabilities`, `vizpex://safety/rules`, `vizpex://project/state`, `vizpex://project/graph`, `vizpex://presets`, `vizpex://captions/style-defaults`, `vizpex://assets/layout`, `vizpex://assets/catalog`, `vizpex://registry/domains`, `vizpex://workflows/reference-clone-master`, `vizpex://remotion/compositions`, `vizpex://integrations/editor-bridge`.

Templates: `vizpex://tool/{name}`, `vizpex://presets/{presetId}`, `vizpex://assets/entry/{id}`, `vizpex://workflows/refclone/{sessionId}`.

### Prompts (14)

`reference-clone-master` · `reels-short-from-brief` · `kinetic-captions-pass` · `color-match-shot` · `cutout-subject-composite` · `audio-finishing-mix` · `deliver-netflix` · `deliver-bbc` · `dcmp-accessible-captions` · `remotion-motion-graphics` · `setup-asset-library` · `timeline-qa-and-fix` · `recover-uncertain-operation` · `new-project-from-scratch`

Each prompt returns a structured user message referencing the relevant resources, preset rules and tool names. List them with `vizpex-mcp prompts` or `prompts/list`.

---

## Security & safety model

- **No arbitrary execution.** The server never evaluates strings as shell commands. FFmpeg, ffprobe and Python helpers are spawned as argument arrays (`execFile`/`spawn`) with explicit timeouts and `shell: false`. No generic "run script" tool exists.
- **Revision guard on every mutation.** Project tools declare `expected_revision` in their schema (injected automatically). Missing → `EXPECTED_REVISION_REQUIRED` (with `details.current_revision`); stale → `REVISION_CONFLICT` (with expected/actual). Nothing is written on conflict.
- **Optimistic concurrency + idempotency.** Each patch is keyed by `idempotency_key` (caller-supplied or derived from tool + arguments). Retrying the same key + same arguments returns the stored result (`replayed: true`) without re-applying; the same key with different arguments fails with `IDEMPOTENCY_KEY_REUSED`.
- **Post-edit readback.** After every successful project mutation the gateway reads the graph again, compares the reported revision and checks the change is visible. A mismatch raises `READBACK_MISMATCH` / `READBACK_FAILED`.
- **Uncertain outcomes are never auto-retried.** If the adapter cannot confirm whether a mutation was applied (timeout, 5xx, invalid bridge response), the gateway records a pending recovery entry, returns `HOST_RECOVERY_REQUIRED` with an acknowledgement token, and blocks further project mutations until the operation is resolved with `vizpex.recovery.*` tools.
- **Checkpoints, undo, redo, dry-run.** Every successful local patch pushes an automatic undo checkpoint. `vizpex.checkpoint.create` and `vizpex.checkpoint.list` are editor/read-only tools; restoring or stepping history (`vizpex.checkpoint.rollback`, `vizpex.checkpoint.undo`, `vizpex.checkpoint.redo`) is admin-profile only (and requires `expected_revision` where it mutates the graph). The HTTP bridge exposes the same operations (`/checkpoints`, `/rollback`, `/undo`, `/redo`, `/dry-run`).
- **Profiles.** `admin` tools are off unless both `VIZPEX_PROFILE=admin` and `VIZPEX_ALLOW_ADMIN=1`. A call can lower, never raise, its profile.
- **OAuth hardening.** PKCE required, hashed token storage, refresh rotation with reuse detection, consent page with optional password, no plain HTTP auth bypass off-loopback.
- **Privacy.** State lives under `~/.vizpex-mcp/` (override `VIZPEX_STATE_DIR`). Nothing leaves your machine unless you configure a remote `VIZPEX_PUBLIC_URL`, call an env-gated stock provider, or enable a hosted speech service yourself. `vizpex.captions.transcribe` uses local faster-whisper only.

See [`SECURITY.md`](SECURITY.md) and [`docs/EDITOR_BRIDGE.md`](docs/EDITOR_BRIDGE.md).

---

## Packaging: MCPB, Claude plugin, Agent Skill

```bash
npm run build:artifacts
# = npm run build && npm run build:mcpb && npm run build:plugin
```

| Artifact | Producer | Contents |
| --- | --- | --- |
| `release-artifacts/vizpex-mcp-server-<version>.mcpb` | `scripts/build-mcpb.mjs` | MCP Bundle (`manifest_version` 0.3) validated with the official `mcpb` CLI and packed with `mcpb pack`. Entry point `server/dist/cli.js`, command `node ${__dirname}/server/dist/cli.js stdio`; includes `dist/`, production `node_modules/`, `scripts/`, `assets-schema/`, `remotion-studio` source, `skills/`, `docs/`. |
| `release-artifacts/vizpex-editor-plugin-<version>.zip` | `scripts/build-plugin-artifacts.mjs` | Claude Code plugin: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`, `skills/vizpex-editor/`, docs, license/notices. |
| `release-artifacts/vizpex-editor-skill-<version>.zip` | `scripts/build-plugin-artifacts.mjs` | Standalone Agent Skill folder (`vizpex-editor/SKILL.md` + references). Copy into `~/.claude/skills/` or any client skills directory. |
| `release-artifacts/mcpb-build-report.json`, `plugin-build-report.json` | both | Sizes, SHA-256 hashes, entry lists, install hints. |

Manifest source: `mcpb/manifest.json`. Plugin source: `.claude-plugin/plugin.json` + `.claude-plugin/marketplace.json` + `.mcp.json`. Skill source: `skills/vizpex-editor/SKILL.md`.

npm tarball contents are controlled by `package.json#files` (`dist/`, `scripts/*.py`, `scripts/*.mjs`, `scripts/requirements.txt`, `remotion-studio` sources, `skills/`, `.claude-plugin/`, `docs/`, `assets-schema/`, root docs). Check with `npm pack --dry-run`.

---

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIZPEX_PROFILE` | `editor` | `readonly` · `editor` · `admin`. |
| `VIZPEX_ALLOW_ADMIN` | unset | Must be `1` together with `admin` profile to unlock admin tools. |
| `VIZPEX_ADAPTER` | `local` | `local` (file-backed store) or `bridge` (HTTP editor bridge). |
| `VIZPEX_EDITOR_BRIDGE_URL` | `http://127.0.0.1:51847` | Bridge base URL when `VIZPEX_ADAPTER=bridge`. |
| `VIZPEX_BRIDGE_TOKEN` | unset | Optional bearer token sent to the bridge. |
| `VIZPEX_PROJECT_STORE` | `~/.vizpex-mcp/project.json` | Local project JSON graph. |
| `VIZPEX_STATE_DIR` | `~/.vizpex-mcp` | Recovery ledger, OAuth state, refclone sessions. |
| `VIZPEX_ASSET_ROOT` | `~/VizpexAssets` | Asset library root (30 leaf folders). |
| `VIZPEX_FFMPEG` / `VIZPEX_FFPROBE` | from `PATH` | FFmpeg/ffprobe binaries. |
| `VIZPEX_FFMPEG_TIMEOUT_MS` | `600000` | Timeout for FFmpeg renders. |
| `VIZPEX_PYTHON` | `python3` | Interpreter for helper scripts. |
| `VIZPEX_BROWSER_EXECUTABLE` | unset | Chrome/Chromium binary for Remotion renders. |
| `VIZPEX_REMOTION_STUDIO_URL` | unset | Studio URL advertised in snapshots (optional). |
| `VIZPEX_DEFAULT_PRESET` | `social.reels_tiktok_shorts` | Preset used when `audit_timeline` omits `preset`. |
| `VIZPEX_HTTP_HOST` / `VIZPEX_HTTP_PORT` | `127.0.0.1` / `8787` | HTTP bind address. |
| `VIZPEX_PUBLIC_URL` | unset | Public HTTPS origin for OAuth metadata (required off-loopback). |
| `VIZPEX_OAUTH_PASSWORD` | unset | Optional password on the consent page. |
| `VIZPEX_OAUTH_AUTO_APPROVE` | `0` | Local development only: skip the consent page. |
| `VIZPEX_OAUTH_ACCESS_TOKEN_TTL_SEC` / `VIZPEX_OAUTH_REFRESH_TOKEN_TTL_SEC` | `3600` / `2592000` | Token lifetimes. |
| `VIZPEX_ALLOW_INSECURE_HTTP` | unset | Must be `1` to allow `http --no-auth` off-loopback. |
| `VIZPEX_WHISPER_MODEL` / `VIZPEX_WHISPER_DEVICE` / `VIZPEX_WHISPER_COMPUTE_TYPE` | `base` / `auto` / `int8` | Defaults for `captions.transcribe`. |
| `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `UNSPLASH_ACCESS_KEY` | unset | Optional stock providers (never required). |

Copy `.env.example` to `.env` to configure locally; `.env` is git-ignored and loaded quietly by the CLI from the working directory and the package root.

---

## Development & verification

```bash
npm install
npm run typecheck        # tsc --noEmit
npm run lint             # eslint
npm run test             # vitest (unit + integration + real FFmpeg/Python/OAuth tests)
npm run build            # tsc → dist/
npm run verify:python    # python3 scripts/check_python.py  (add --strict/--json for CI-style checks)
npm run verify           # typecheck && lint && test && build

# Remotion studio
cd remotion-studio && npm install && npm run typecheck

# Packaging
npm run build:artifacts
npm pack --dry-run
```

CI (`.github/workflows/ci.yml`) runs the Node matrix (20, 22 × Ubuntu, Windows, macOS) with FFmpeg installed, then typecheck, lint, tests and build, plus a Python check job and a Remotion typecheck job. `publish.yml` runs on `v*` tags: verifies, builds artifacts (`.mcpb`, plugin zip, Agent Skill zip), publishes to npm with provenance (`npm publish --provenance --access public`), and creates a GitHub Release with the artifacts attached.

Nothing is published or pushed by a normal build or test run.

---

## Project layout

```
vizpex-mcp-server/
├── src/
│   ├── cli.ts                 # vizpex-mcp CLI (stdio, http, doctor, tools, prompts, resources, version, help)
│   ├── server.ts              # McpServer with exactly 5 always-on tools
│   ├── index.ts               # library barrel
│   ├── config.ts / paths.ts / version.ts
│   ├── gateway/               # gateway.ts, oauth.ts, http.ts, index.ts
│   ├── registry/              # define.ts, registry.ts, matrices.ts, json-schema.ts, tools/*.ts (855 tools)
│   ├── adapter/               # EditorAdapter, LocalEditorAdapter, HttpEditorAdapter, patches, errors
│   ├── media/                 # timecode, process, ffprobe, ffmpeg-runner, captions
│   ├── presets/               # 6 delivery presets + compliance engine
│   ├── assets/                # AssetLibrary, manifest v2.0, schema, search
│   ├── safety/                # recovery ledger, audit, snapshot, connection
│   ├── workflows/             # reference-clone-master v2 (RefCloneManager)
│   ├── prompts/               # resources.ts (13 + 4 templates), prompts.ts (14 prompts)
│   └── util/                  # result.ts (VizpexError), fs.ts
├── scripts/                   # _vizpex_common.py + 9 helper scripts, requirements.txt, build-mcpb.mjs, build-plugin-artifacts.mjs
├── assets-schema/             # catalog.json (97), assets_manifest.template.json, mogrt_registry.json, premiere_plugins_registry.json
├── mcpb/manifest.json         # desktop bundle manifest source
├── .claude-plugin/            # plugin.json, marketplace.json
├── .mcp.json                  # MCP server registration for the Claude Code plugin
├── skills/vizpex-editor/      # Agent Skill (SKILL.md + references)
├── remotion-studio/           # Remotion 4 studio (SpringCameraRig, KineticCaptions, LayeredSubjectScene, HookAndCTACard, showcase)
├── docs/                      # ARCHITECTURE.md, WORKFLOWS.md, EDITOR_BRIDGE.md, ASSETS.md
├── tests/                     # vitest suites (unit, integration, python, remotion, packaging, branding)
├── .github/workflows/         # ci.yml, publish.yml
├── .env.example · LICENSE · THIRD_PARTY_NOTICES.md · SECURITY.md · CHANGELOG.md
```

---

## License & third-party notices

MIT © 2026 Vizpex. See [`LICENSE`](LICENSE).

This is an independent, white-label implementation. Concepts from two MIT-licensed community projects are acknowledged with their full verbatim license notices in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md):

- `leancoderkavy/premiere-pro-mcp`
- `hetpatel-11/Adobe_Premiere_Pro_MCP`

Public tool names, prompts, resources, CLI output and documentation are Vizpex-branded. Upstream product names appear only in `THIRD_PARTY_NOTICES.md` and in asset-folder / registry file names that are part of the data schema (`11_Premiere_FX_Templates`, `premiere_plugins_registry.json`).
