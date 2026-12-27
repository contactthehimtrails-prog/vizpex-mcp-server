# Workflows

Every edit follows the same loop: **verify → snapshot → search → invoke → audit**. This document walks through the mandatory `reference-clone-master v2` workflow in detail and summarises the other guided workflows shipped as prompts.

## The universal loop

```jsonc
// 1. vizpex.verify_connection  {}
// 2. vizpex.get_state_snapshot { "include_graph": false, "include_audit": true }   → note revision
// 3. vizpex.search_tools       { "query": "trim clip", "limit": 5, "include_schema": true }
// 4. vizpex.invoke_tool        { "tool": "vizpex.clip.trim", "arguments": { … , "expected_revision": 4 } }
// 5. vizpex.audit_timeline     { "preset": "social.reels_tiktok_shorts" }
```

Rules that apply to every workflow:

- Pass the `revision` returned by `get_state_snapshot` (or by the previous successful edit) as `expected_revision` on every project mutation. A conflict (`REVISION_CONFLICT`) means someone else moved the project: re-read the snapshot and re-plan; do not blindly retry.
- Use `idempotency_key` when a retry after a transport error must not double-apply. Reusing a key with different arguments fails with `IDEMPOTENCY_KEY_REUSED`.
- On `HOST_RECOVERY_REQUIRED`, **stop mutating**. Inspect the project graph, call `vizpex.recovery.status`, then `vizpex.recovery.acknowledge { token, note }` once you have verified the real state.
- Audit before delivery and after large edit batches.

---

## reference-clone-master v2 (mandatory for reference-based edits)

Use this workflow whenever the user supplies a reference video, a "make it like this" request, or asks to match pacing/structure/style. It is exposed as the prompt `reference-clone-master`, the resource `vizpex://workflows/reference-clone-master`, the per-session resource `vizpex://workflows/refclone/{sessionId}`, and eleven tools under `vizpex.workflows.refclone.*`.

```text
Phase A — deep reference analysis
   .start → .analyze
Phase B — hybrid routing (Remotion compositions + editor patches)
   .plan → .apply_plan → render queued Remotion compositions → (assemble output cut)
Phase C — 3 mandatory side-by-side visual diff passes
   .set_output (optional) → .diff_pass × 3, reviewing visual_diff.jpg and fixing between passes
Delivery
   vizpex.workflows.export_for_preset → vizpex.presets.audit → vizpex.audit_timeline
```

`vizpex.workflows.refclone.status { session_id }` always returns `next.next_tool` and `next.instruction`; follow it rather than guessing.

### Step 0 — start a session

```json
{
  "tool": "vizpex.workflows.refclone.start",
  "arguments": {
    "reference_path": "/Users/you/refs/viral_hook_ref.mp4",
    "goal": "Clone the pacing and caption energy for a 28-second product teaser",
    "name": "teaser-clone",
    "preset": "social.reels_tiktok_shorts"
  }
}
```

Returns `session_id`, the phase overview, `session.phase_c.required_passes: 3` and `timestamps_per_pass: 6`, plus `next`. Sessions live under `<VIZPEX_STATE_DIR>/refclone/<sessionId>/session.json`.

### Phase A — deep reference analysis

```json
{
  "tool": "vizpex.workflows.refclone.analyze",
  "arguments": {
    "session_id": "rc_…",
    "deep": true,
    "transcribe": true,
    "model": "tiny",
    "scene_threshold": 0.3,
    "palette_samples": 6
  }
}
```

What happens:

1. `ffprobe` reads duration, resolution, fps, codecs and audio presence (`REFERENCE_NOT_FOUND`, `REFERENCE_HAS_NO_VIDEO` on bad input).
2. FFmpeg scene detection (`select='gt(scene,T)'`, `scene_threshold` 0.01–0.99) finds cuts; loudness is analysed with EBU R128 when audio exists.
3. Shots are built from cut boundaries (`buildShotBoundaries`) and assigned to beats: **hook** (opening), **body** (middle), **cta** (closing).
4. Palette swatches are sampled from evenly spaced frames (2–12 with `palette_samples`; default 6).
5. With `deep: true` (default) `scripts/deep_ref_analyze.py` adds cut scores, per-shot brightness/motion/palette, pacing class, energy profile and rule-based recommendations. It writes `deep_ref_analysis.json` into the session artifacts folder. If the script or its optional libraries are missing, analysis continues with FFmpeg-only data and the summary records why.
6. With `transcribe: true` the deep script runs local faster-whisper (model `tiny` / `base` / `small` / `medium` / `large-v3`) and stores segments (`start_sec`, `end_sec`, `text`), language and WPM. No paid API is involved. `transcribe: false` keeps the call cheap.

The response includes `phase_a` (`duration_sec`, `width`, `height`, `fps`, `shots[]`, `scene_cuts_sec[]`, `palette[]`, `loudness`, `beats[]`, `recommendations[]`, `transcript`) and `next`.

### Phase B — hybrid routing plan

```json
{ "tool": "vizpex.workflows.refclone.plan", "arguments": { "session_id": "rc_…" } }
```

`buildRoutingPlan` produces a deterministic plan with `counts` (`total`, `editor`, `remotion`, `shots`, `transitions`, `captions`) and two routes:

**Editor route (`items` with `route: "editor"`)** — turned into adapter patches on apply:

- one `clip.add` per reference shot, placed on the reference timeline (so cuts, trims and grading stay deterministic and reversible);
- a heuristic transition suggestion per detected cut: `zoomin` (0.3 s) when either neighbouring shot is shorter than 1.2 s, otherwise `fade`; suggestions are not applied unless explicitly selected;
- (on apply) `marker.add` for the hook/body/CTA beat ranges and `caption.replace` with the transcript cues when a transcript is available.

**Remotion route (`route: "remotion"` + `remotion_render_queue`)** — procedural motion graphics rendered locally:

| Item | Composition | Props highlights | Suggested file |
| --- | --- | --- | --- |
| `remotion_hook_card` | `HookAndCTACard` (`variant: "hook"`) | `headline` from goal/name (≤ 42 chars), `subline`, palette `accentColor`/`secondaryColor`, `width`, `height`, `fps`, `durationInFrames` | `hook_card.mov` |
| `remotion_kinetic_captions` (only with a transcript) | `KineticCaptions` | `cues` (first 120 segments), palette colors, `wordsPerPage: 3`, stage fps/size, duration | `kinetic_captions.mov` |
| `remotion_layered_subject` | `LayeredSubjectScene` | first 4 palette hexes, `title`, `caption: "Hybrid route · Remotion layer"`, stage fps/size, duration | `layered_subject.mov` |
| `remotion_cta_card` | `HookAndCTACard` (`variant: "cta"`) | `headline: "FOLLOW FOR MORE"`, `subline: "@vizpex"`, palette colors, stage fps/size, duration | `cta_card.mov` |

Review the source and plan with the user. Only after explicit approval to use the reference itself as timeline media, apply the editor plan:

```json
{
  "tool": "vizpex.workflows.refclone.apply_plan",
  "arguments": { "session_id": "rc_…", "name": "teaser-clone cut", "expected_revision": 7, "confirm_reference_assembly": true }
}
```

- Requires `expected_revision` and explicit `confirm_reference_assembly`; places the reference itself, not replacement assets. Suggested transitions are off unless `include_suggested_transitions: true`. The adapter receives a batch and the target and source clips are read back; host atomicity depends on the adapter.
- Returns `sequence_id`, `revision`, `applied`, `operations`, `patches`, `remotion_render_queue` and `next`.
- Render each queue item with the Remotion studio (`remotion-studio/scripts/render.mjs --composition <id> --props <file> --output <file>`), then composite the rendered overlays with the editor sequence (import the renders as clips on a top track or export the base timeline and overlay with FFmpeg) into one output video file.

### Phase C — three side-by-side visual diff passes

Register the rendered output cut, then run pass 1:

```json
{ "tool": "vizpex.workflows.refclone.set_output", "arguments": { "session_id": "rc_…", "output_video_path": "/Users/you/renders/teaser_v1.mp4" } }
```

```json
{
  "tool": "vizpex.workflows.refclone.diff_pass",
  "arguments": {
    "session_id": "rc_…",
    "output_video": "/Users/you/renders/teaser_v1.mp4",
    "notes": "Hook text lands later than reference; colours cooler in shot 2"
  }
}
```

Rules enforced by `diffPass`:

- Phase A must exist (`PHASE_A_REQUIRED`) and the Phase B plan must be applied (`PHASE_B_REQUIRED`); the output file must exist (`OUTPUT_VIDEO_REQUIRED` / `OUTPUT_VIDEO_NOT_FOUND`) and contain video (`OUTPUT_HAS_NO_VIDEO`, `OUTPUT_TOO_SHORT`).
- **Exactly six timestamps** are required. Defaults are 5%, 23%, 41%, 59%, 77% and 95% of the comparable duration (the shorter of reference and output, clamped just inside the end). Custom `timestamps_sec` must contain exactly six strictly increasing values inside `[0, commonDuration]` (`INVALID_TIMESTAMPS`).
- Maximum three passes; a fourth call fails with `DIFF_PASSES_COMPLETE`. Each pass is stored in `artifacts/pass_<n>/visual_diff.jpg` and copied to `artifacts/visual_diff.jpg`.
- The sheet always has **LEFT = REFERENCE** and **RIGHT = OUTPUT**, six rows with timestamp badges and per-row metrics. `scripts/make_diff_sheet.py` (Pillow) renders it when available; otherwise an FFmpeg grid fallback is built automatically (`renderer: "ffmpeg-fallback"` and a note explaining why).
- Each pass records `rows[]` (`time_sec`, `ref_avg_rgb`, `out_avg_rgb`, `color_distance`, `mean_abs_diff`), `mean_abs_diff`, `mean_color_distance`, timestamps and your `notes`.

The loop is not "call three times and stop": after **each** pass, open `visual_diff.jpg`, compare the reference (left) with the output (right) at all six timestamps, and fix the biggest differences before re-rendering and running the next pass. Typical fixes:

| Difference you see | Fix |
| --- | --- |
| Colour / exposure drift | `scripts/match_color.py --input out_frame.png --reference ref_frame.png --output preview.jpg` (or the `color-match-shot` prompt) then apply grade via `vizpex.clip.set_temperature`, `set_tint`, `set_exposure`, `set_contrast`, `set_saturation`, or FFmpeg filters. |
| Cut points off by a few frames | `vizpex.clip.trim` / `vizpex.clip.move` on the affected shot, or adjust the transition duration; verify with `vizpex.project.get_sequence` and `vizpex.media.detect_scene_cuts`. |
| Subject pop / background mismatch | `scripts/cutout_subject.py --input frame.png --output subject.png --trim` and place the cutout on an upper track or use it in `LayeredSubjectScene`. |
| Hook / CTA typography off | Re-render `HookAndCTACard` with adjusted `headline`, `subline`, colors or `durationInFrames`. |
| Caption rhythm off | Re-render `KineticCaptions` with corrected cue timings (`wordsPerPage` 1–3), or update timeline captions with `vizpex.captions.replace_cues`. |
| Audio energy mismatch | `vizpex.media.analyze_loudness`, then `vizpex.media.normalize_loudness` or preset export with two-pass loudnorm. |

After the third pass the session status becomes `complete` and `next.next_tool` is `null`.

### Delivery

```json
{
  "tool": "vizpex.workflows.export_for_preset",
  "arguments": {
    "input_path": "/Users/you/renders/teaser_v3.mp4",
    "output_path": "/Users/you/renders/teaser_final.mp4",
    "preset": "social.reels_tiktok_shorts",
    "crf": 18,
    "loudnorm": "two-pass"
  }
}
```

The export helper scales/pads to the preset, converts fps, encodes H.264/AAC (or the preset codec), optionally burns subtitles, normalises loudness and verifies the output (decode check, probe, loudness compliance). Then run `vizpex.presets.audit { preset, sequence_id, input_path }` and `vizpex.audit_timeline { preset }` and fix every error before hand-off.

### Refclone tools reference

| Tool | Side effect | Purpose |
| --- | --- | --- |
| `vizpex.workflows.refclone.start` | filesystem | Create a session. |
| `vizpex.workflows.refclone.analyze` | filesystem | Phase A deep analysis (optional transcript). |
| `vizpex.workflows.refclone.plan` | filesystem | Phase B routing plan. |
| `vizpex.workflows.refclone.apply_plan` | project | After explicit review and confirmation, apply reference-source patches (`expected_revision`); transitions are opt-in. |
| `vizpex.workflows.refclone.set_output` | filesystem | Register the rendered output path. |
| `vizpex.workflows.refclone.diff_pass` | filesystem | Record one Phase C pass (max 3). |
| `vizpex.workflows.refclone.status` | none | Summary, latest diff sheet, next tool. |
| `vizpex.workflows.refclone.get` | none | Full session document. |
| `vizpex.workflows.refclone.list` | none | All sessions. |
| `vizpex.workflows.refclone.abort` | filesystem | Abort a session (completed sessions cannot be aborted). |
| `vizpex.workflows.export_for_preset` | filesystem | Preset export + verification + loudness report. |

---

## Other guided workflows

Each has a matching MCP prompt (`prompts/get` with the prompt name) that returns a step-by-step brief with exact tool names and resource URIs.

### Short-form video from a brief (`reels-short-from-brief`)

1. `vizpex.sequence.create` at 1080×1920 / 30 fps (or reuse an empty sequence).
2. Find footage with `vizpex.assets.search` (catalog fallback works before ingest) or `vizpex.assets.fetch_stock` if a provider key is configured.
3. Place clips with `vizpex.clip.add`; cut pauses/extra footage with `vizpex.clip.split`, `vizpex.clip.trim`, `vizpex.clip.ripple_delete`.
4. Animate with the generated property tools (`vizpex.clip.set_scale`, `vizpex.clip.nudge_position_x`, …) and `vizpex.keyframe.set_*` / `vizpex.keyframe.set`.
5. Add transitions (`vizpex.transition.apply_*`), markers, audio and aligned SFX (`vizpex.assets.sfx_align` → `vizpex.assets.sfx_place_aligned`).
6. Captions: `vizpex.captions.replace_cues` / `vizpex.captions.transcribe`, then `vizpex.captions.fit_style_to_preset` and `vizpex.audit_timeline { preset: "social.reels_tiktok_shorts" }` (top 14% / bottom 22% / right 15% clear, 1–3 words per line).
7. Deliver: `vizpex.workflows.export_for_preset` → `vizpex.presets.audit_reels_tiktok_shorts` or `vizpex.presets.export_reels_tiktok_shorts`.

### Kinetic captions pass (`kinetic-captions-pass`)

1. `vizpex.captions.transcribe { media_path, model, import_to_timeline: true, expected_revision }` (local faster-whisper; writes JSON + SRT sidecars under `<VIZPEX_STATE_DIR>/captions`).
2. `vizpex.captions.get_style` / `vizpex.captions.set_style` or `vizpex.captions.apply_style_preset`, `vizpex.captions.fit_style_to_preset { preset: "social.reels_tiktok_shorts" }` — 1–3 words per page, 24 chars/line, ≤ 35 CPS.
3. `vizpex.captions.lint` → fix `cue.too_fast`, `cue.too_many_words`, `cue.line_too_long` using `vizpex.captions.rewrap_lines`, `vizpex.captions.shift`, `vizpex.captions.transform_text`, `vizpex.captions.replace_cues`.
4. `vizpex.captions.export_text` / `vizpex.captions.export_file` for SRT/VTT/ASS sidecars.
5. For motion-graphics captions use the Remotion `KineticCaptions` composition (`remotion-motion-graphics`).

### Colour match shot (`color-match-shot`)

1. `vizpex.media.extract_frame` on the output clip (same timestamp as the reference frame) and on the reference.
2. `python3 scripts/match_color.py --input out.png --reference ref.png --output preview.jpg` (run with `VIZPEX_PYTHON`; needs Pillow) → `grading` {exposure, contrast, saturation, temperature, tint}, derived white-balance multipliers and a predicted preview.
3. Apply with `vizpex.clip.set_exposure`, `set_contrast`, `set_saturation`, `set_temperature`, `set_tint` (or `set_*` keyframed variants) and `vizpex.clip.add_effect` when a LUT/filter is needed.
4. Re-extract a frame and compare; note colour drift in `refclone.diff_pass` notes when inside the workflow.

### Cutout subject composite (`cutout-subject-composite`)

1. `vizpex.media.extract_frame` at the chosen time.
2. `python3 scripts/cutout_subject.py --input frame.png --output subject.png [--method auto|rembg|grabcut] [--alpha-matting] [--trim]` — rembg U2-Net is preferred, OpenCV GrabCut is the fallback; outputs RGBA + coverage/bbox/center metrics.
3. Layer the cutout: add it as an image clip on a higher video track with `vizpex.clip.add { media_kind: "image" }`, animate `position_x` / `position_y` / `scale`, or pass it as `subjectImage` to Remotion `LayeredSubjectScene`. Use `vizpex://assets/layout` and the session's sampled palette for consistent backgrounds.

### Audio finishing mix (`audio-finishing-mix`)

1. `vizpex.audio.mix_summary`, `vizpex.audio.list_tracks`, `vizpex.audio.get_chain` to inspect the chain.
2. Voice: `vizpex.audio.set_highpass_hz`, `set_denoise_db`, `set_deesser`, `set_compressor_threshold_db` / `set_compressor_ratio`, `set_limiter_ceiling_db`, or presets `vizpex.audio.apply_voice_preset` / `apply_podcast_preset`.
3. Music ducking: `vizpex.audio.duck_music_under_dialogue`; balance with `vizpex.audio.set_gain` / `set_pan` and clip properties `volume_db`.
4. Measure with `vizpex.media.analyze_loudness`, normalise with `vizpex.media.normalize_loudness` or the preset export; verify with `vizpex.media.check_loudness_for_preset` / `vizpex.presets.audit`.

### Broadcast / streaming deliveries

- **Netflix (`deliver-netflix`)**: `vizpex.presets.export_netflix` / `vizpex.presets.audit_netflix` — 3840×2160 ProRes + 24-bit PCM MOV, −27 LKFS ±2, −2 dBTP, captions ≤ 2 lines × 42 chars, ≤ 20 CPS (17 for kids via `max_cps` override in lint tools), 0.833–7 s cues, ≥ 0.083 s gaps. Provide SRT/VTT/ASS sidecars; `vizpex.captions.lint { preset: "broadcast.netflix" }` must pass.
- **BBC (`deliver-bbc`)**: `vizpex.presets.export_bbc` / `audit_bbc` — −23 LUFS ±0.5, −1 dBTP, speech rate 160–180 WPM, ≤ 17 CPS, ≤ 2 lines × 37 chars, ≥ 0.08 s gaps, 90% title-safe area.
- **DCMP accessible captions (`dcmp-accessible-captions`)**: `vizpex.captions.transform_text` or manual cue edits so every spoken cue starts with a speaker ID (`HOST: …` or `[HOST]` style matching the lint regex `^[A-Z][A-Z0-9 .&'()/_-]{0,31}:\s+`) and non-speech sounds are bracketed (`[door creaks]`). Lint with `vizpex.captions.lint { preset: "access.dcmp" }` — `cue.missing_speaker_id` and `cue.missing_non_speech_description` are errors. Then `vizpex.presets.check_captions_dcmp`, `vizpex.presets.audit_dcmp`, `vizpex.presets.export_dcmp`.

### Remotion motion graphics (`remotion-motion-graphics`)

1. `vizpex://remotion/compositions` lists compositions and their source files.
2. Prepare a props JSON matching the composition (see `remotion-studio/src/Root.tsx` defaults and `remotion-studio/README.md`).
3. Run `node remotion-studio/scripts/render.mjs --composition <id> --props props.json --output out/<file>.mov` (or `.mp4` / `.webm`). Use `.mov` (ProRes 4444) or `.webm` (VP9) when alpha is needed, e.g. overlaying on editor footage.
4. Import the render with `vizpex.media.import_and_place` or `vizpex.clip.add`, then audit.

### Timeline QA and fix (`timeline-qa-and-fix`)

1. `vizpex.audit_timeline { preset, check_media_exists: true, max_issues: 100 }` (or `vizpex.presets.audit`).
2. Fix by issue code: gaps → `vizpex.clip.move` / `ripple_delete`; overlaps → `vizpex.clip.trim` / `move`; missing media → `vizpex.media.check_paths` then `admin.relink_media` (admin profile) or per-clip relink via `vizpex.media.import_and_place`; caption rules → `vizpex.captions.*`; loudness → `vizpex.audio.*` / `vizpex.media.normalize_loudness`.
3. Re-run the audit until `summary.errors === 0`, then deliver.

### Recover an uncertain operation (`recover-uncertain-operation`)

1. Do **not** replay the mutation. Call `vizpex.get_state_snapshot { include_graph: true }` and `vizpex.recovery.status`.
2. Compare the graph with your last known state (revision, sequence, clip counts, captions) against the pending record's `tool`, `expected_revision` and `last_known_revision`.
3. If the edit landed, keep it (or undo through the editor/admin tools); if not, plan a fresh call with the current revision.
4. `vizpex.recovery.acknowledge { token: "rcv_…", note: "Verified clip clip_3 absent in graph" }` — single use. Mutations unblock immediately.

### New project (`new-project-from-scratch`) and asset library setup (`setup-asset-library`)

- New project: `vizpex.project.get_settings` / `update_settings`, `vizpex.sequence.create`, `vizpex.track.add`, `vizpex.marker.add_chapter_points`, then add media. Default project state already has a main sequence and V1/A1/caption tracks.
- Asset library: `vizpex.assets.provider_status` → `vizpex.assets.scaffold_folders` → add files (or `vizpex.assets.fetch_stock`) → `vizpex.assets.ingest` → `vizpex.assets.search`. Details in [`ASSETS.md`](ASSETS.md).
