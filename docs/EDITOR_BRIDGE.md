# Editor Bridge Contract

Vizpex talks to an external editor (or any host that can expose a project graph) through the transport-agnostic `EditorAdapter` interface. The default adapter is the local, file-backed `LocalEditorAdapter`; setting `VIZPEX_ADAPTER=bridge` switches to `HttpEditorAdapter`, which speaks the HTTP + WebSocket protocol described here.

Reference implementation: `src/adapter/http-adapter.ts` (client). The contract is deliberately small: **three required reads/writes plus one required write**, with an optional group for checkpoints, history and dry runs.

```
┌───────────────────────┐   HTTP (JSON)    ┌─────────────────────────┐
│ Vizpex MCP Server     │ ───────────────▶ │ Vizpex editor bridge    │
│ HttpEditorAdapter     │ ◀─────────────── │ (your host process)     │
│ 127.0.0.1 → :51847    │   WebSocket /ws  │ owns the real project   │
└───────────────────────┘ ◀─────────────── └─────────────────────────┘
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIZPEX_ADAPTER` | `local` | Set to `bridge` to use `HttpEditorAdapter`. |
| `VIZPEX_EDITOR_BRIDGE_URL` | `http://127.0.0.1:51847` | Base URL of the bridge (no trailing slash needed). |
| `VIZPEX_BRIDGE_TOKEN` | unset | Optional bearer token sent as `Authorization: Bearer <token>` on HTTP and WebSocket upgrade requests. |

Timeouts are fixed in the client: **10 s** for reads (`GET /graph`, `/revision`, `/checkpoints`, `/health`) and **60 s** for mutations (`POST /patch`, `/rollback`, `/checkpoints`, `/undo`, `/redo`, `/dry-run`). `GET /health` uses at most 3 s. Keep the bridge on loopback or behind TLS.

## Data model

The bridge exchanges the same JSON structures defined in `src/adapter/types.ts` (exported from the package root). A `ProjectGraph` looks like:

```json
{
  "schema_version": "1.0",
  "project_id": "prj_…",
  "name": "My project",
  "revision": 12,
  "settings": { "width": 1080, "height": 1920, "fps": 30, "sample_rate": 48000 },
  "active_sequence_id": "seq_main",
  "sequences": [
    {
      "id": "seq_main",
      "name": "Main",
      "width": 1080,
      "height": 1920,
      "fps": 30,
      "duration_sec": 12.5,
      "tracks": [
        { "id": "trk_v1", "kind": "video", "name": "V1", "index": 0, "locked": false, "muted": false, "hidden": false, "clips": [], "properties": {} }
      ],
      "markers": [],
      "transitions": []
    }
  ],
  "caption_tracks": [],
  "created_at": "2026-01-01T00:00:00.000Z",
  "updated_at": "2026-01-01T00:00:05.000Z"
}
```

Rules:

- `revision` is a monotonically increasing integer ≥ 1, incremented by exactly 1 for every applied mutation (a batch counts as one mutation).
- The bridge is the **single writer** of the graph. All mutations arrive as `EditorPatch[]`.
- After applying a batch, bump `revision`, persist/save, and broadcast the new revision on `/ws`.

## Endpoints

All request and response bodies are UTF-8 JSON. Paths are relative to the base URL.

### `GET /graph` → `ProjectGraph` (required)

Returns the complete current graph (HTTP 200, JSON object directly — not wrapped).

### `GET /revision` → `{ "revision": 12, "project_id": "prj_…" }` (required)

`revision` must be a number. Used by the gateway for `EXPECTED_REVISION_REQUIRED` hints and recovery diagnostics.

### `GET /health` → `AdapterHealth` (recommended)

```json
{ "ok": true, "backend": "my-editor-bridge", "project_id": "prj_…", "project_name": "My project", "revision": 12, "detail": "optional" }
```

If this fails or returns `ok: false`, `vizpex.verify_connection` reports the adapter as unhealthy but the server still starts. `HttpEditorAdapter.health()` never throws.

### `POST /patch` → `ApplyPatchResult` (required)

Request:

```json
{
  "patches": [
    { "op": "sequence.set_in_out", "sequence_id": "seq_main", "in_point_sec": 0, "out_point_sec": 5 },
    { "op": "marker.add", "marker": { "id": "m1", "time_sec": 1, "name": "HOOK", "comment": "beat" } }
  ],
  "expected_revision": 12,
  "idempotency_key": "gw_3f2a…",
  "source": "vizpex.marker.add"
}
```

- `expected_revision` is the optimistic guard. If it does not equal the current revision, reject with **HTTP 409** and code `REVISION_CONFLICT` — do **not** apply anything.
- `idempotency_key` (optional) identifies this logical mutation. If the key was already applied with the same payload, return the originally stored result with `"replayed": true` and `revision` unchanged. If the key was used with a different payload, reject with **HTTP 409** code `IDEMPOTENCY_KEY_REUSED`. Keep keys for at least 1 hour (Vizpex keeps 200 entries).
- `source` is the tool name, for logs/audit.
- Apply batches **atomically**: validate every patch first; on any validation error reject with `applied: false` and leave the graph and revision untouched.

Success response:

```json
{
  "ok": true,
  "revision": 13,
  "project_id": "prj_…",
  "applied": 2,
  "operations": ["sequence.set_in_out", "marker.add"],
  "changes": [{ "op": "sequence.set_in_out", "sequence_id": "seq_main" }, { "op": "marker.add", "sequence_id": "seq_main", "target_id": "m1" }],
  "replayed": false
}
```

The client treats a 2xx response as valid only when `ok === true` and `revision` is a number; anything else is an **uncertain outcome**.

### `POST /rollback` → `RollbackResult` (required by the `EditorAdapter` interface)

Request: `{ "checkpoint_id": "ckpt_000004_ab12cd", "expected_revision": 14 }`.
Response: `{ "ok": true, "revision": 15, "project_id": "prj_…", "restored_from": "ckpt_000004_ab12cd", "checkpoint_id": "ckpt_000004_ab12cd" }`.
Rollback increments the revision (it is a new state, not a rewind). If the checkpoint does not exist, use **HTTP 404** code `NO_CHECKPOINT`.

### Optional history endpoints

| Endpoint | Request | Response | Notes |
| --- | --- | --- | --- |
| `GET /checkpoints` | – | `{ "checkpoints": CheckpointInfo[] }` | `CheckpointInfo = { id, label, created_at, revision, operation?, kind: "auto" \| "manual" \| "redo" }` |
| `POST /checkpoints` | `{ "label": "Before colour pass", "expected_revision": 13 }` | `CheckpointInfo` | `expected_revision` optional. |
| `POST /undo` | `{ "expected_revision": 13 }` | `RollbackResult` | Restores the most recent auto checkpoint. No history → 404 `NO_CHECKPOINT`. |
| `POST /redo` | `{ "expected_revision": 13 }` | `RollbackResult` | Re-applies the last undone state. |
| `POST /dry-run` | `{ "patches": EditorPatch[], "expected_revision": 13 }` | `DryRunResult` | Must not mutate or broadcast. |

`DryRunResult = { ok: true, revision, would_change, applied, operations, summary: string[], preview: ProjectGraph }`.

If an optional endpoint returns `404` or `405`, the client surfaces `UNSUPPORTED_BY_BRIDGE` for the corresponding tool (`CHECKPOINTS_UNSUPPORTED` is raised earlier by tools when the adapter method is absent).

### `/ws` → WebSocket revision events

- Connect to `ws(s)://<bridge-host>/ws` with the same optional `Authorization: Bearer …` header.
- The bridge sends a JSON text message whenever the revision changes:

```json
{ "type": "revision", "revision": 14 }
```

- Any message with a numeric `revision` updates `adapter.lastWebSocketRevision` and notifies listeners registered with `adapter.onRevision(fn)`.
- The client reconnects with exponential backoff (1 s, 2 s, 4 s, 8 s, 16 s, capped at 30 s) and resets the backoff after a successful open. The WebSocket is advisory: every mutation is still guarded by `expected_revision` on `/patch`.

## Error responses and client mapping

Non-2xx HTTP responses should carry a JSON body:

```json
{ "ok": false, "code": "REVISION_CONFLICT", "message": "Expected revision 12 but the project is at 13.", "details": { "expected_revision": 12, "actual_revision": 13 }, "applied": false }
```

`HttpEditorAdapter` maps failures as follows:

| Bridge response | Client classification | Vizpex result |
| --- | --- | --- |
| HTTP 409 or `code: "REVISION_CONFLICT"` (any status) | `RevisionConflictError(expected_revision, actual_revision)` | `REVISION_CONFLICT` — safe to re-read state and retry a fresh call. `actual_revision` falls back to `-1` when missing in `details`. |
| HTTP 5xx | `UncertainOutcomeError` | `HOST_RECOVERY_REQUIRED` — the mutation may or may not have been applied; gateway records a recovery entry and blocks further project mutations until acknowledged. |
| HTTP 4xx with `code` `PATCH_INVALID`, `NOT_FOUND`, `IDEMPOTENCY_KEY_REUSED`, `NO_CHECKPOINT` | definitive rejection | The original code/message/details are returned; no recovery record. |
| HTTP 404/405 with another code | `UNSUPPORTED_BY_BRIDGE` | The bridge does not implement that operation. |
| Other 4xx | definitive rejection | Original code/message. |
| 2xx `/patch` or `/dry-run` with malformed body (missing `ok: true` or numeric `revision`) | `UncertainOutcomeError` | `HOST_RECOVERY_REQUIRED`. |
| Network error, connection reset or timeout on a mutation | `UncertainOutcomeError` | `HOST_RECOVERY_REQUIRED` — **never** auto-retried. |
| Network error on a read (`/graph`, `/revision`, checkpoints) | `BridgeUnavailableError` | `BRIDGE_UNAVAILABLE`. |

This mapping is the heart of the safety model: the bridge must return `applied: false` (with a 4xx status) whenever it is **certain** nothing was written, and must let transport failures or 5xx surface as uncertain. Never return HTTP 200 with `ok: false` for a mutation that did happen.

## Patch semantics

The 39 patch operations are defined in `src/adapter/types.ts`. A bridge implementing them should match `LocalEditorAdapter` behaviour. Key points:

| Area | Semantics |
| --- | --- |
| Sequences | `sequence.create` adds a sequence and makes it active; `sequence.update` changes name/width/height/fps and recomputes duration; `sequence.delete` removes the sequence; `sequence.activate` switches `active_sequence_id`; `sequence.duplicate` clones a sequence (with optional new `id`/`name`); `sequence.set_in_out` sets/clears in/out points. Tools that omit `sequence_id` operate on the active sequence unless stated otherwise. |
| Tracks | `track.add` appends (or inserts at `index`) a video/audio/caption track; `track.update` accepts `name`, `locked`, `muted`, `hidden`, `gain_db`, `pan`, `index`, `properties`; `track.set_property` stores any snake_case property (defaults come from `DEFAULT_TRACK_PROPERTIES`); `track.remove` refuses when clips remain unless the tool empties it first. |
| Clips | `clip.add` places a clip on a video/audio track (`media_path`, `start_sec`, `duration_sec`/`end_sec`, `source_in_sec`, optional `name`, `kind`, `properties`, `id`). `clip.update` patches name/color/source_in/media_path/properties. `clip.move` changes `start_sec` and optionally `track_id`. `clip.trim` changes in/out points and duration. `clip.split` splits at an absolute timeline `time_sec`. `clip.ripple_delete` accepts `clip_id` **or** a `start_sec`/`end_sec` range and closes the gap on that track. `clip.set_property` validates numeric/enum/string/bool properties; `clip.nudge_property` adds `delta` and clamps to optional `min`/`max`; `clip.reset_property` restores the default. Effects live in `clip.effects`. |
| Keyframes | `keyframe.set` upserts at clip-local `time_sec` (sorted by time) with `value` and optional easing (`linear`, `hold`, `ease_in`, `ease_out`, `ease_in_out`, `bezier` + control points); `keyframe.remove` removes by id or time; `keyframe.clear` removes all for a property; `keyframe.shift` moves times by `delta_sec` (clamped to the clip duration); `keyframe.scale_values` maps `value → value * factor + offset`; `keyframe.ease` updates easing. |
| Transitions | `transition.apply` references `from_clip_id` and optionally `to_clip_id` (auto-resolves to the next clip on the same track), `type` (one of the 56 xfade names or `fade`/`zoomin` aliases), `duration_sec`; it upserts by `(from_clip_id, to_clip_id)`. `transition.remove` takes `transition_id`. |
| Markers | `marker.add` upserts by id (or generates one); `marker.remove` deletes by id. |
| Captions | `caption.replace` replaces all cues on a per-sequence caption track, creating the track if missing (`cues: []` is valid); `caption.style` updates keys of `DEFAULT_CAPTION_STYLE` only. |
| Media | `media.relink` rewrites clip `media_path` from `old_path` to `new_path` across the graph. |
| Project | `project.update_settings` merges partial settings (width, height, fps, sample_rate, …). |

Numeric clip properties and defaults are listed in `src/registry/matrices.ts` (`NUMERIC_CLIP_PROPERTIES`, `KEYFRAME_PROPERTIES`, `ENUM_CLIP_PROPERTIES`). All of these are exported from the package root for bridge authors.

## Minimal bridge example

The quickest way to test a client against the bridge protocol is to expose a `LocalEditorAdapter` over HTTP yourself (production bridges should translate patches into native editor actions instead):

```ts
// bridge-example.mjs — illustrative; adapt persistence and auth to your host.
import express from 'express';
import { WebSocketServer } from 'ws';
import { LocalEditorAdapter } from '@vizpex/mcp-server';

const adapter = new LocalEditorAdapter({ filePath: process.env.VIZPEX_PROJECT_STORE ?? './bridge-project.json' });
const app = express();
app.use(express.json({ limit: '16mb' }));

// Optional shared-secret check (Vizpex sends VIZPEX_BRIDGE_TOKEN as a bearer token).
app.use((req, res, next) => {
  const expected = process.env.VIZPEX_BRIDGE_TOKEN;
  if (expected && req.headers.authorization !== `Bearer ${expected}`) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'Bad or missing token.' });
  next();
});

app.get('/health', async (_req, res) => res.json(await adapter.health()));
app.get('/graph', async (_req, res) => res.json(await adapter.getProjectGraph()));
app.get('/revision', async (_req, res) => { const graph = await adapter.getProjectGraph(); res.json({ revision: graph.revision, project_id: graph.project_id }); });
app.get('/checkpoints', async (_req, res) => res.json({ checkpoints: await adapter.listCheckpoints() }));
app.post('/checkpoints', async (req, res) => res.json(await adapter.createCheckpoint(req.body.label, { expectedRevision: req.body.expected_revision })));

// Translate adapter errors into the bridge error body. Definitive rejections are 4xx with applied:false;
// anything uncertain must surface as 5xx (or a dropped connection) so Vizpex records a recovery entry.
const mutation = (handler) => async (req, res) => {
  try {
    res.json(await handler(req.body));
  } catch (error) {
    const code = error?.code ?? 'BRIDGE_ERROR';
    const status = code === 'REVISION_CONFLICT' || code === 'IDEMPOTENCY_KEY_REUSED' ? 409 : code === 'PATCH_INVALID' ? 422 : code === 'NO_CHECKPOINT' || code === 'NOT_FOUND' ? 404 : error?.uncertain ? 503 : 400;
    res.status(status).json({ ok: false, code, message: error?.message ?? String(error), details: error?.details, applied: status >= 500 ? undefined : false });
  }
};

app.post('/patch', mutation((b) => adapter.applyPatch(b.patches, { expectedRevision: b.expected_revision, idempotencyKey: b.idempotency_key, source: b.source })));
app.post('/dry-run', mutation((b) => adapter.dryRun(b.patches, { expectedRevision: b.expected_revision })));
app.post('/rollback', mutation((b) => adapter.rollback(b.checkpoint_id, { expectedRevision: b.expected_revision })));
app.post('/undo', mutation((b) => adapter.undo({ expectedRevision: b.expected_revision })));
app.post('/redo', mutation((b) => adapter.redo({ expectedRevision: b.expected_revision })));

const server = app.listen(51847, '127.0.0.1');
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (socket) => adapter.onRevision((revision) => socket.readyState === 1 && socket.send(JSON.stringify({ type: 'revision', revision }))));
```

(Adjust the imported class name/path to your installed package version; `LocalEditorAdapter` and all patch types are re-exported from `@vizpex/mcp-server`.)

## Implementing a real bridge: checklist

1. **Own the revision.** Load the graph, keep an in-memory copy, save after every successful mutation, increment `revision` exactly once per applied batch.
2. **Validate before writing.** Return `PATCH_INVALID` (4xx, `applied: false`) for unknown sequence/track/clip ids, bad property names or out-of-range values. Leave state untouched.
3. **Honour `expected_revision`.** 409 + `REVISION_CONFLICT` with `details.expected_revision` / `details.actual_revision` when stale.
4. **Implement idempotency.** Remember `idempotency_key` → `{ fingerprint, result }` for at least an hour (200 entries); replay or reject as described above.
5. **Distinguish definite vs uncertain failures.** Only return 4xx when you *know* nothing was written. Timeouts, crashes and 5xx are uncertain by definition.
6. **Broadcast revisions.** Send `{ "type": "revision", "revision": n }` on `/ws` after persistence.
7. **Authenticate and bind to loopback.** Or terminate TLS in front and require `VIZPEX_BRIDGE_TOKEN`.
8. **Keep reads fast.** `GET /graph` and `GET /revision` are called by snapshots, post-edit readback and revision hints.

## Testing against a fake bridge

`tests/http-adapter.test.ts` in this repository starts a small in-process HTTP + WebSocket fake implementing this contract (including 409 conflicts, 5xx uncertain outcomes and malformed 200 responses) and asserts the client's classification. Use it as executable documentation.
