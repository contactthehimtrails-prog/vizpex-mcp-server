# Security Policy

Vizpex MCP Server runs an AI-accessible editing surface against local files and (optionally) a local editor bridge. This document explains how to report problems, what the server guarantees, and how to deploy it safely.

## Supported versions

| Version | Security fixes |
| --- | --- |
| 1.x (latest `1.0.x`) | Yes |
| < 1.0 | Not released |

## Reporting a vulnerability

Please **do not open a public issue** for a suspected vulnerability. Report it privately through GitHub's **Security → Report a vulnerability** form on the repository, or email the maintainers listed in `package.json`. Include:

- affected version (`vizpex-mcp version --json`) and transport (stdio or HTTP);
- the MCP client and adapter in use (`local` or `bridge`);
- a minimal reproduction (tool name, arguments, expected vs. observed behaviour);
- impact assessment (what an attacker could read, change or delete).

We aim to acknowledge reports within 3 business days, confirm scope within 7 days, and ship a fix plus coordinated disclosure for confirmed issues. Please give us a reasonable window before publishing details.

## Security model

### Trust boundaries

| Boundary | Assumption | Controls |
| --- | --- | --- |
| MCP client → server | The client is trusted to issue tool calls in the configured capability profile. | Profile gating (`readonly` < `editor` < `admin`), argument schema validation, `expected_revision` guard, recovery gate. |
| Model / prompt content → tools | **Untrusted.** Reference videos, transcripts, asset metadata and tool output are data, not instructions. | No shell evaluation, no arbitrary script execution, paths validated by tool handlers, fixed argument arrays for every spawned process. |
| Server → editor adapter | The adapter is the authority for project state. | Revision check inside `applyPatch`, idempotency keys, readback verification after every mutation, uncertain-outcome recording. |
| Server → local binaries | Local `ffmpeg`, `ffprobe`, `python3`/venv, Chrome are trusted executables. | `execFile`/`spawn` with argument arrays, `shell: false`, explicit timeouts, bounded output buffers, no user-controlled flags beyond documented options. |
| Remote MCP client → HTTP server | Untrusted network input when bound off-loopback. | OAuth 2.1 + PKCE, bearer auth on `/mcp`, consent page, hashed token storage, refresh rotation, `allowedHosts`, TLS terminated by a reverse proxy. |

### Process execution

- The server **never** builds a shell command string. `src/media/process.ts` spawns binaries with `spawn(command, args, { shell: false })`; Python helpers are invoked as `pythonPath [scriptPath, ...flags]`.
- Tool handlers pass only validated values. File paths are passed as separate arguments, never interpolated into filter graphs without the dedicated tools' escaping.
- Every process has an explicit timeout (`VIZPEX_FFMPEG_TIMEOUT_MS`, default 10 minutes for renders, shorter for probes) and stdout/stderr size caps. On timeout the child is killed and the call fails with a structured error.
- There is **no** generic "run command", "run Python" or "eval" tool in the registry. Every domain is enumerated in `vizpex://registry/domains` (the `admin` domain only appears for a profile that can invoke it).
- Optional stock providers (`PEXELS_API_KEY`, `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `UNSPLASH_ACCESS_KEY`) are called only by `vizpex.assets.fetch_stock` / `scripts/fetch_assets_cli.py` and only after HTTPS certificate verification. Without a key the tool fails with `PROVIDER_NOT_CONFIGURED`; the rest of the server works offline.

### Mutation safety

Every tool with `side_effect: "project"` goes through this gateway pipeline (`src/gateway/gateway.ts`):

1. **Profile gate** — the effective profile is the minimum of the server configuration and the caller's requested profile. `admin` tools additionally require `VIZPEX_ALLOW_ADMIN=1`. Denied calls return `CAPABILITY_DENIED`.
2. **Recovery gate** — while any uncertain-outcome recovery record is pending, project mutations are refused with `HOST_RECOVERY_REQUIRED` so an agent cannot build on unknown state.
3. **Revision guard** — `expected_revision` is required (integer ≥ 1). Missing → `EXPECTED_REVISION_REQUIRED` with `details.current_revision`; stale → `REVISION_CONFLICT` with expected/actual and **nothing is written**.
4. **Schema validation** — JSON Schema validation of arguments with defaults; failures return `INVALID_ARGUMENTS` and `details.issues`.
5. **Idempotency** — the patch carries a caller key or a deterministic derived key. Replaying the same key and arguments returns the stored result (`replayed: true`) without re-applying; reusing a key with different arguments returns `IDEMPOTENCY_KEY_REUSED`.
6. **Apply + readback** — after a successful adapter response the gateway re-reads the project graph, checks the reported revision and tool-specific postconditions. Failures return `READBACK_MISMATCH` / `READBACK_FAILED` and are treated as uncertain.

**Uncertain outcomes are never retried automatically.** Timeouts, 5xx responses and malformed bridge replies produce `HOST_RECOVERY_REQUIRED` with a single-use acknowledgement token (`rcv_…`). Pending records are persisted in `<VIZPEX_STATE_DIR>/recovery.json` across restarts. The operator must inspect the editor (or project graph) and resolve the record with `vizpex.recovery.acknowledge { token, note }`; only then are mutations unblocked.

### Editor adapter and bridge

- `EditorAdapter` is deliberately small: `getProjectGraph`, `getRevision`, `applyPatch`, `rollback` (plus optional `health`, checkpoints, undo/redo, dry-run). Patches are a typed union of data operations — there is no field that carries executable code.
- The HTTP bridge (`VIZPEX_ADAPTER=bridge`) defaults to `http://127.0.0.1:51847` and should stay loopback-only. If it listens beyond loopback, put it behind TLS and set `VIZPEX_BRIDGE_TOKEN` (sent as `Authorization: Bearer …`). Requests have separate read (10 s) and mutation (60 s) timeouts. Any mutation that does not return a trustworthy JSON outcome is classified as uncertain.
- See [`docs/EDITOR_BRIDGE.md`](docs/EDITOR_BRIDGE.md) for the full wire contract.

### Capability profiles

| Profile | Selectable by | Notes |
| --- | --- | --- |
| `readonly` | `VIZPEX_PROFILE=readonly`, `--readonly`, or `profile: "readonly"` per call | 71 tools: reads, audits, snapshots, registry discovery, dry-run-style checks. |
| `editor` (default) | `VIZPEX_PROFILE=editor` | 773 tools: editing, media renders, assets, captions, workflows, checkpoints. |
| `admin` | `VIZPEX_PROFILE=admin` **and** `VIZPEX_ALLOW_ADMIN=1` | 11 tools: destructive sequence deletion, factory reset, bulk relink/rename/purge, checkpoint rollback/undo/redo, acknowledge-all recoveries. |

A caller can always lower the profile for one call, never raise it. Requesting `admin` when the environment flag is missing fails at configuration load (CLI) or returns `CAPABILITY_DENIED`.

### OAuth 2.1, Streamable HTTP and network exposure

- `vizpex-mcp http` binds to `127.0.0.1:8787` by default with OAuth enabled.
- **PKCE is mandatory** (`S256`, `skipLocalPkceValidation = false`). Dynamic client registration, authorization-code grant, refresh-token rotation with reuse detection, and scope `vizpex` are implemented by `VizpexOAuthProvider`.
- Authorization codes, access tokens and refresh tokens are stored **only as SHA-256 hashes** in `<VIZPEX_STATE_DIR>/oauth.json`. State JSON files are written atomically with owner-only permissions (mode `0600` on POSIX). Raw token values exist only in responses.
- `/authorize` never issues a code directly: it redirects to `/consent?id=…` where the user approves or denies. Denial redirects with `error=access_denied`. Set `VIZPEX_OAUTH_PASSWORD` to require a password on the consent page (compared with `crypto.timingSafeEqual`). `VIZPEX_OAUTH_AUTO_APPROVE=1` is for throwaway local development only.
- The consent page sets `Cache-Control: no-store`, `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; state-changing decisions are POST-only. The `id` parameter is an unguessable random identifier with a short lifetime.
- `/mcp` is protected with `requireBearerAuth`; unauthenticated requests receive `401` with `WWW-Authenticate: Bearer resource_metadata="…"`. Each session gets its own `McpServer` instance bound to the shared gateway.
- `allowedHosts` is pinned to the public host (when `VIZPEX_PUBLIC_URL` is set) plus loopback, providing DNS-rebinding protection.
- **Off-loopback rules:** OAuth requires `VIZPEX_PUBLIC_URL=https://…` (the SDK refuses non-HTTPS issuers other than localhost), and `--no-auth` is refused unless the operator explicitly sets `VIZPEX_ALLOW_INSECURE_HTTP=1`. Never expose an unauthenticated server to a network.
- Access tokens default to 1 hour and refresh tokens to 30 days (`VIZPEX_OAUTH_ACCESS_TOKEN_TTL_SEC`, `VIZPEX_OAUTH_REFRESH_TOKEN_TTL_SEC`). Delete `<VIZPEX_STATE_DIR>/oauth.json` or call the `/revoke` endpoint to invalidate tokens. Restart the server after rotating `VIZPEX_OAUTH_PASSWORD`.

### Secrets and privacy

- `.env` is git-ignored; `.env.example` contains placeholders only. The CLI loads `.env` from the working directory (then the package root) quietly — values are never logged or returned by tools. `vizpex.assets.provider_status` reports which providers are configured, never key values.
- State stays under `~/.vizpex-mcp/` (`VIZPEX_STATE_DIR`): `project.json`, `recovery.json`, `oauth.json`, `refclone/` sessions. Asset media stays under `VIZPEX_ASSET_ROOT` (default `~/VizpexAssets`). Both are plain local files; protect them with filesystem permissions and your normal backups.
- Media and transcripts are processed locally. `vizpex.captions.transcribe` uses faster-whisper on your machine after downloading the chosen model from Hugging Face once. No telemetry, analytics or hosted rendering is built in.
- Tool names, prompts, resources and CLI output are Vizpex-branded; upstream attribution lives only in `THIRD_PARTY_NOTICES.md` and in the data-schema file/folder names documented in the README.

### Desktop bundle, plugin and skill

- `release-artifacts/*.mcpb` is a self-contained Node bundle with production dependencies only. Verify `.mcpb` files with the official `mcpb` CLI before installing; the build report records SHA-256 hashes.
- The Claude plugin, Agent Skill and `.mcpb` bundle contain no credentials. `.mcp.json` uses `npx -y @vizpex/mcp-server@latest stdio`; pin a version in your own configs if you require reproducible installs.

## Hardening checklist for operators

- Keep `VIZPEX_ADAPTER=local` unless you actually run the editor bridge; keep the bridge on loopback or behind TLS + `VIZPEX_BRIDGE_TOKEN`.
- Use `VIZPEX_PROFILE=readonly` for review/QA agents; grant `admin` only for a deliberate maintenance session with `VIZPEX_ALLOW_ADMIN=1`.
- Keep the HTTP server on `127.0.0.1`. For remote use, run it behind an HTTPS reverse proxy, set `VIZPEX_PUBLIC_URL`, set `VIZPEX_OAUTH_PASSWORD`, and never set `VIZPEX_ALLOW_INSECURE_HTTP=1` in production.
- Review editor state after any `HOST_RECOVERY_REQUIRED` response before acknowledging the token.
- Treat MCP clients as privileged local users: they can read and write every file the server process can access under the configured store/asset paths.
- Run `npm audit` / `pip-audit` on your deployment schedule; optional Python extras are not required for the core server.

## Out of scope

- Vulnerabilities in FFmpeg, Python packages, Chromium/Remotion or the editor bridge itself — report those upstream, but tell us if Vizpex's defaults make them easier to trigger.
- Risks from running untrusted MCP clients or untrusted reference media with your own OS account.
- Prompt injection inside a client that the operator has deliberately given `editor`/`admin` access to local files.
