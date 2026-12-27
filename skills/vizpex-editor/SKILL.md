---
name: vizpex-editor
description: Edit video timelines through the Vizpex MCP Server — search the 855-tool registry, apply revision-guarded edits, lint captions and loudness against six delivery presets, run the mandatory reference-clone-master v2 workflow with 3 side-by-side visual diff passes, and manage the 30-folder local asset library.
---

# Vizpex Editor Skill

Use this skill whenever a task involves video editing, timeline assembly, captions, transitions, audio mixing, colour matching, delivery compliance (Reels/TikTok/Shorts, YouTube, square feed, Netflix, BBC, DCMP) or cloning a reference video through the **Vizpex MCP Server**.

The server exposes only **five always-on MCP tools**; everything else (855 tools across 18 domains) is discovered through `vizpex.search_tools` and executed through `vizpex.invoke_tool`.

## Golden rules

1. **Always use the five-tool loop**: `verify_connection` → `get_state_snapshot` → `search_tools` → `invoke_tool` → `audit_timeline`. Never guess a tool name or argument — search for it and pass `include_schema: true` when unsure.
2. **Every project mutation needs `expected_revision`** — the `revision` from the latest snapshot or from the previous successful edit's result. Do not cache it across edits.
3. **`REVISION_CONFLICT` means re-read, re-plan, retry** with the new revision. Never retry the same `expected_revision`.
4. **`HOST_RECOVERY_REQUIRED` means stop mutating.** The previous call may or may not have landed. Inspect state, acknowledge with the returned token (`vizpex.recovery.acknowledge { token, note }`), then resume with a fresh revision. Never blindly replay.
5. **No arbitrary code or shell tools exist.** Use only registry tools and the documented local helper scripts (`scripts/*.py`, `remotion-studio/scripts/render.mjs`).
6. **Audit before delivering** with `vizpex.audit_timeline` and the preset-specific `vizpex.presets.audit*` / caption lint tools. Fix every error.
7. **Reference video → `reference-clone-master v2` is mandatory**: Phase A deep analysis → Phase B hybrid routing (Remotion + editor patches) → Phase C **3 visual diff passes** against `visual_diff.jpg` (LEFT reference, RIGHT output, 6 timestamps). Do not skip passes or declare completion before pass 3.

## Capability profiles

| Profile | What it can do | How to enable |
| --- | --- | --- |
| `readonly` | Inspect state, search, lint, analyse, probe media | `VIZPEX_PROFILE=readonly` or `--readonly` |
| `editor` (default) | All timeline edits, captions, audio, exports, assets, workflows | default / `VIZPEX_PROFILE=editor` |
| `admin` | Undo/redo/rollback, sequence delete, factory reset, relink, bulk rename, recovery acknowledge-all | `VIZPEX_PROFILE=admin` **and** `VIZPEX_ALLOW_ADMIN=1` |

Admin tools are denied (`CAPABILITY_DENIED`) unless the server was started with admin enabled. Inside `vizpex.invoke_tool` / `vizpex.search_tools` you may pass `profile` to narrow scope, never to escalate.

## Tool domains at a glance

`project` (7) · `sequence` (6) · `track` (8) · `clip` (290) · `keyframe` (170) · `transition` (119) · `audio` (79) · `captions` (82) · `media` (21) · `presets` (22) · `assets` (12) · `workflows` (11) · `timecode` (6) · `marker` (4) · `checkpoint` (5) · `recovery` (2) · `system` (4) · `admin` (7).

Quick examples (always confirm with `search_tools`):

| Need | Tool |
| --- | --- |
| Create a sequence, inspect it | `vizpex.sequence.create`, `vizpex.project.get_sequence`, `vizpex.project.get_graph` |
| Add/trim/split/move clips | `vizpex.clip.add`, `vizpex.clip.trim`, `vizpex.clip.split`, `vizpex.clip.move`, `vizpex.clip.ripple_delete` |
| Animate a property | `vizpex.clip.set_scale`, `vizpex.clip.nudge_position_x`, `vizpex.keyframe.set`, `vizpex.keyframe.ease_*` |
| Transitions | `vizpex.transition.apply_fade`, `vizpex.transition.apply_zoomin`, `vizpex.transition.clear_*` |
| Captions | `vizpex.captions.replace_cues`, `vizpex.captions.transcribe`, `vizpex.captions.fit_style_to_preset`, `vizpex.captions.lint` |
| Audio | `vizpex.audio.set_gain`, `vizpex.audio.apply_voice_preset`, `vizpex.audio.duck_music_under_dialogue`, `vizpex.audio.mix_summary` |
| FFmpeg media | `vizpex.media.probe`, `vizpex.media.extract_frame`, `vizpex.media.analyze_loudness`, `vizpex.media.normalize_loudness`, `vizpex.media.xfade`, `vizpex.media.export_preset` |
| Assets | `vizpex.assets.search`, `vizpex.assets.sfx_align`, `vizpex.assets.sfx_place_aligned`, `vizpex.assets.ingest` |
| Presets | `vizpex.presets.export_<slug>`, `vizpex.presets.audit_<slug>`, `vizpex.presets.check_captions_<slug>` |
| Recovery/checkpoints | `vizpex.recovery.status`, `vizpex.recovery.acknowledge`, `vizpex.checkpoint.create`, `vizpex.checkpoint.rollback` (admin) |

Full cheatsheet: [`references/tools-cheatsheet.md`](references/tools-cheatsheet.md).

## Delivery presets and safe areas

| Preset id | Frame | Audio | Captions |
| --- | --- | --- | --- |
| `social.reels_tiktok_shorts` | 1080×1920, 30 fps | −14 LUFS ±1 / −1 dBTP | Clear top 14%, bottom 22%, right 15%; **1–3 words per line**, 1 line, 24 chars, ≤ 35 CPS, 0.2–2.5 s, 0.2 s gaps |
| `social.youtube_landscape` | 1920×1080, 30 fps | −14 LUFS ±1 / −1 dBTP | 5% safe margins, title-safe 90%; ≤ 2 lines, 42 chars, ≤ 20 CPS, 0.5–7 s |
| `social.square_feed` | 1080×1080, 30 fps | −14 LUFS ±1 / −1 dBTP | 5% margins; ≤ 2 lines, 32 chars, ≤ 8 words/cue, ≤ 20 CPS, 0.5–6 s |
| `broadcast.netflix` | 3840×2160, 24 fps | −27 LKFS ±2 / −2 dBTP | ≤ 2 lines, 42 chars, ≤ 20 CPS, 0.833–7 s, gaps ≥ 0.083 s; ProRes + 24-bit PCM MOV |
| `broadcast.bbc` | 1920×1080, 25 fps | −23 LUFS ±0.5 / −1 dBTP | ≤ 2 lines, 37 chars, ≤ 17 CPS, 160–180 WPM (target 170), 0.8–7 s, gaps ≥ 0.08 s |
| `access.dcmp` | 1920×1080, 30 fps | −23 LUFS ±2 / −2 dBTP | Speaker IDs + bracketed non-speech descriptions required; ≤ 17 CPS, 150–180 WPM, 0.8–7 s |

Slugs for preset tools: `reels_tiktok_shorts`, `youtube_landscape`, `square_feed`, `netflix`, `bbc`, `dcmp`. Details: [`references/presets.md`](references/presets.md).

For vertical Shorts/Reels always use `vizpex.presets.safe_area` and keep captions and key titles out of the top 14%, bottom 22% and right 15%; rewrap captions to **1–3 words per line** with `vizpex.captions.rewrap_lines` / `fit_style_to_preset`.

## reference-clone-master v2 (mandatory workflow)

Trigger: the user provides a reference video or asks to match pacing, structure, caption energy, colour or style of an example.

1. **Start** — `vizpex.workflows.refclone.start { reference_path, goal, name?, preset?, output_video_path? }` → `session_id`.
2. **Phase A — deep analysis** — `vizpex.workflows.refclone.analyze { session_id, deep: true, transcribe: true, model: "tiny"|"base"|…, scene_threshold: 0.3, palette_samples: 6 }`. Local FFmpeg + PySceneDetect/faster-whisper only; no paid APIs. Read `phase_a` (shots, cuts, palette, loudness, beats, transcript, recommendations).
3. **Phase B — plan** — `vizpex.workflows.refclone.plan { session_id }`. Inspect `counts`, editor `items` (one `clip.add` per shot, `transition.apply` at cuts — `zoomin` for shots < 1.2 s else `fade`), and the `remotion_render_queue` (`HookAndCTACard` hook/CTA, `KineticCaptions`, `LayeredSubjectScene`).
4. **Apply** — `vizpex.workflows.refclone.apply_plan { session_id, name?, sequence_id?, expected_revision }` applies editor patches atomically (sequence, clips, transitions, markers, captions) and returns the render queue. Then render queue items locally with `node remotion-studio/scripts/render.mjs --composition <id> --props <props.json> --output <file>` (props must be a **file path**), and assemble the output cut (register it with `set_output` or pass `output_video` to `diff_pass`).
5. **Phase C — 3 diff passes (mandatory)** — for pass 1, 2, 3: `vizpex.workflows.refclone.diff_pass { session_id, output_video, notes?, timestamps_sec? }`. It writes `artifacts/pass_N/visual_diff.jpg` and `artifacts/visual_diff.jpg` — LEFT = REFERENCE, RIGHT = OUTPUT, exactly 6 timestamps. **Open and actually inspect the image after every pass**, list the largest differences in `notes` on the next pass, and fix them before re-rendering (colour → `scripts/match_color.py` + clip colour properties; cut timing → `clip.trim`/`clip.move`; captions → `captions.replace_cues` or `KineticCaptions`; audio → `media.normalize_loudness`; typography → re-render `HookAndCTACard`).
6. **Complete** — after pass 3 the session status is `complete`. `vizpex.workflows.refclone.status { session_id }` tells you `next.next_tool`.
7. **Deliver** — `vizpex.workflows.export_for_preset { input_path, output_path, preset, crf?, loudnorm? }`, then `vizpex.presets.audit { preset, input_path, sequence_id }` and `vizpex.audit_timeline { preset }`.

Hard rules: do not call `diff_pass` before Phase A + applied Phase B; do not exceed 3 passes (`DIFF_PASSES_COMPLETE`); do not claim visual parity without inspecting the latest `visual_diff.jpg`.

Full workflow reference: [`references/workflows.md`](references/workflows.md).

## Asset library essentials

- 12 top folders, **30 leaf folders** (29 content + `99_Normalized_Cache`), manifest `assets_manifest.json` **v2.0**, 97-entry starter catalog (`assets-schema/catalog.json`), 9 MOGRT templates, 8 optional effect packs.
- Fresh library: `vizpex.assets.scaffold_folders` → place files (or env-gated `vizpex.assets.fetch_stock`) → `vizpex.assets.ingest` → `vizpex.assets.search`.
- Search before ingest still works against the catalog (`vizpex.assets.list_catalog` / `vizpex.assets.search` fallback).
- SFX: every catalog SFX has a `peak_offset_sec`. Use `vizpex.assets.sfx_align { target_sec }` then `vizpex.assets.sfx_place_aligned { sfx_id, target_sec, expected_revision }` so the transient lands on the cut.
- No paid APIs: providers (`PEXELS_API_KEY`, `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `UNSPLASH_ACCESS_KEY`) are optional and fail with `PROVIDER_NOT_CONFIGURED` when unset.

Details: `docs/ASSETS.md` and resource `vizpex://assets/layout`.

## Remotion studio

Local Remotion 4 compositions in `remotion-studio/`:

| Composition | Size | Purpose |
| --- | --- | --- |
| `HookAndCTACard` | 1080×1920 | Hook / CTA cards (`variant: "hook" | "cta"`, `headline`, `subline`, colours) |
| `KineticCaptions` | 1080×1920 | 1–3 word spring captions (`cues`, `accentColor`, …) |
| `LayeredSubjectScene` | 1080×1920 | Parallax layered subject composite (`subjectImage`, cutout PNG, headline, scrim gradient) |
| `SpringCameraRig` showcase (`SpringCameraShowcase`) | 1920×1080 | Spring camera rig demo |

Render with `node remotion-studio/scripts/render.mjs --composition <id> --props <props.json> --output <file>` (`--still --frame N` for stills). Local browser: set `VIZPEX_BROWSER_EXECUTABLE` to a Chrome/Chromium binary. Use `.mov`/`.webm` when alpha is required.

## Safety and recovery protocol

- **Revision guard**: every `side_effect: "project"` tool requires `expected_revision`; success bumps the revision by 1 and the gateway performs a post-edit readback (`post_edit_readback.verified: true`). Missing → `EXPECTED_REVISION_REQUIRED`; stale → `REVISION_CONFLICT`.
- **Idempotency**: pass `idempotency_key` on `invoke_tool` for retry-safe mutations. Same key + same arguments replays the stored result; same key + different arguments → `IDEMPOTENCY_KEY_REUSED`.
- **Uncertain outcomes**: adapter timeout/5xx/malformed response raises `UncertainOutcomeError`; the gateway records a pending recovery entry and returns `HOST_RECOVERY_REQUIRED` with a single-use `rcv_…` token and blocks further project mutations. Recover: `get_state_snapshot { include_graph: true }` + `vizpex.recovery.status` → decide if the edit landed → `vizpex.recovery.acknowledge { token, note }`.
- **Checkpoints**: edits create automatic checkpoints; `vizpex.checkpoint.create/list` are available to editors; `rollback`, `undo`, `redo` are admin-profile tools.
- **Read-only when unsure**: `vizpex.get_state_snapshot`, `vizpex.audit_timeline`, `vizpex.verify_connection` never mutate and never require a revision.
- **Local-first**: FFmpeg, faster-whisper, Pillow/rembg/PySceneDetect helpers, Remotion; external stock APIs are opt-in by env var. Helper scripts print one JSON object and run with argument arrays (no shell interpolation).

## Standard response shape

Every `vizpex.invoke_tool` result is JSON: success `{ ok: true, tool, duration_ms, revision?, …tool fields, post_edit_readback? }`; failure `{ ok: false, tool, duration_ms, code, message, details?, suggestions? }`. On failure read `code` first, then `details` (for example `current_revision`, `issues`, `token`), and follow the recovery rules above.

## Output expectations

- Report the concrete edits applied (tool names, sequence/clip ids, revisions), the audit summary and the final export path plus its verification status.
- When a check cannot be performed (for example FFmpeg missing, an optional Python library absent, or no output video to diff), say so explicitly instead of claiming success.
- Never publish, push or upload anything unless the user explicitly asks.
