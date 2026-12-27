# Guided workflows reference

Fourteen MCP prompts are registered. Each returns a complete step-by-step brief; this file summarises the most important ones. See `docs/WORKFLOWS.md` for full examples.

## reference-clone-master v2 (mandatory for reference-driven edits)

Workflow id: `reference-clone-master`, version 2. Sessions persist under `<VIZPEX_STATE_DIR>/refclone/<sessionId>/session.json`; diff artifacts live in the session's `artifacts/` folder.

| Step | Tool | Key arguments | Result |
| --- | --- | --- | --- |
| 1 | `vizpex.workflows.refclone.start` | `reference_path`, `goal`, `name?`, `preset?`, `output_video_path?` | `session_id`, `session`, `next` |
| 2 | `vizpex.workflows.refclone.analyze` | `session_id`, `deep=true`, `transcribe?`, `model?`, `scene_threshold?`, `palette_samples?` | `phase_a` (shots, cuts, palette, loudness, beats, transcript, recommendations) |
| 3 | `vizpex.workflows.refclone.plan` | `session_id` | `plan.counts`, editor `items`, `remotion_render_queue` |
| 4 | `vizpex.workflows.refclone.apply_plan` | `session_id`, `expected_revision`, `confirm_reference_assembly: true` after user approval; `name?`, `sequence_id?`, `include_suggested_transitions?` | `sequence_id`, `revision`, `applied`, `operations`, `remotion_render_queue`, `next` |
| 5 | `vizpex.workflows.refclone.set_output` | `session_id`, `output_video_path` | registers the assembled output cut |
| 6 | `vizpex.workflows.refclone.diff_pass` × 3 | `session_id`, `output_video`, `timestamps_sec?` (exactly 6), `notes?` | `pass` result, `visual_diff.jpg` paths, metrics, `next` |
| 7 | `vizpex.workflows.export_for_preset` | `input_path`, `output_path`, `preset`, `crf?`, `loudnorm?` | export + verification |

Other refclone tools: `status` (next tool + instruction), `get` (full session), `list`, `abort`.

### Phase A details

- FFmpeg probe + scene detection + EBU R128 loudness + palette sampling (2–12 swatches).
- `deep_ref_analyze.py` (PySceneDetect when installed, FFmpeg fallback) adds cut scores, per-shot brightness/motion/palette, pacing class, energy profile and rule-based recommendations; optional local faster-whisper transcript (`model` default `base`; use `tiny`/`small` if cached). No paid API.
- Beats: hook (start), body (middle), CTA (closing).

### Phase B routing rules

- Editor route: one `clip.add` per shot; transitions at detected cuts — `zoomin` (0.3 s) when either neighbouring shot is shorter than 1.2 s, otherwise `fade` (0.3 s); `marker.add` for hook/body/CTA (`HOOK · pattern interrupt`, `BODY · value delivery`, `CTA · follow / subscribe`); `caption.replace` when a transcript exists.
- Remotion route: `HookAndCTACard` hook (0 → hook beat end), `KineticCaptions` (transcript segments, max 120, `wordsPerPage: 3`), `LayeredSubjectScene` accent in the body, `HookAndCTACard` CTA (`variant: "cta"`, `FOLLOW FOR MORE` / `@vizpex`), each with a `suggested_output` `.mov` path in `remotion_render_queue`.
- `apply_plan` creates the sequence (or requires an empty `sequence_id`; otherwise `TARGET_SEQUENCE_NOT_EMPTY`), applies all patches in one atomic batch with `expected_revision`, and sets the session to Phase C.

### Phase C rules (enforced)

- Requires Phase A (`PHASE_A_REQUIRED`) and applied Phase B (`PHASE_B_REQUIRED`), plus an existing output video with video stream (`OUTPUT_VIDEO_REQUIRED`, `OUTPUT_VIDEO_NOT_FOUND`, `OUTPUT_HAS_NO_VIDEO`, `OUTPUT_TOO_SHORT`).
- Default timestamps: 5%, 23%, 41%, 59%, 77%, 95% of the common duration. Custom `timestamps_sec`: exactly 6, strictly increasing, within `[0, commonDuration]`, else `INVALID_TIMESTAMPS`.
- Maximum 3 passes (`DIFF_PASSES_COMPLETE` on the 4th).
- Output image: `artifacts/pass_<n>/visual_diff.jpg` and `artifacts/visual_diff.jpg`; LEFT labelled `LEFT · REFERENCE`, RIGHT labelled `RIGHT · OUTPUT`; six rows with timestamp badges and per-row metrics. Pillow renderer via `scripts/make_diff_sheet.py`; automatic FFmpeg grid fallback (`renderer: "ffmpeg-fallback"`).
- Per-pass metrics: `rows[] { time_sec, ref_avg_rgb, out_avg_rgb, color_distance, mean_abs_diff }`, `mean_abs_diff`, `mean_color_distance`.
- **Review loop:** inspect the sheet after each pass, record differences in `notes`, fix, re-render output, run the next pass. After pass 3 the session is `complete` (`next.next_tool: null`).

### Diff fixes

| Problem | Tool / script |
| --- | --- |
| Colour/exposure drift | `scripts/match_color.py --input out.png --reference ref.png --output preview.jpg`; then `vizpex.clip.set_temperature`, `set_tint`, `set_exposure`, `set_contrast`, `set_saturation` (or keyframed variants). |
| Cut timing | `vizpex.clip.trim`, `vizpex.clip.move`, `vizpex.transition.*`, `vizpex.media.detect_scene_cuts`. |
| Subject isolation | `scripts/cutout_subject.py --input frame.png --output subject.png --trim`; layer with `LayeredSubjectScene` or a higher-track image clip. |
| Hook / CTA look | Re-render `HookAndCTACard` via `remotion-studio/scripts/render.mjs`. |
| Caption timing / style | `vizpex.captions.replace_cues`, `shift`, `rewrap_lines`, `fit_style_to_preset`, or re-render `KineticCaptions`. |
| Audio level | `vizpex.media.analyze_loudness` → `vizpex.media.normalize_loudness`. |

## Other prompts

| Prompt | Goal | Main tools |
| --- | --- | --- |
| `reels-short-from-brief` | Build a 9:16 short from a brief | `sequence.create`, `clip.add`, `clip.split/trim/ripple_delete`, `transition.apply_*`, `captions.replace_cues`, `captions.fit_style_to_preset`, `audit_timeline`, `export_for_preset` |
| `kinetic-captions-pass` | Transcribe + 1–3 word kinetic captions | `captions.transcribe`, `captions.set_*`, `captions.fit_style_to_preset`, `captions.rewrap_lines`, `captions.lint`, `captions.export_file` |
| `color-match-shot` | Grade one clip toward a reference frame | `media.extract_frame`, `scripts/match_color.py`, `clip.set_exposure/contrast/saturation/temperature/tint` |
| `cutout-subject-composite` | Cut out a subject and layer a title/CTA | `media.extract_frame`, `scripts/cutout_subject.py`, `clip.add`, `LayeredSubjectScene` |
| `audio-finishing-mix` | Dialogue polish, ducking, loudness | `audio.mix_summary`, `audio.apply_voice_preset`, `audio.set_*`, `audio.duck_music_under_dialogue`, `audio.set_gain`, `media.analyze_loudness`, `media.normalize_loudness` |
| `deliver-netflix` | Netflix-style 4K ProRes delivery | `presets.export_netflix`, `presets.audit_netflix`, `captions.lint { preset: "broadcast.netflix" }` |
| `deliver-bbc` | UK broadcast delivery | `presets.export_bbc`, `presets.audit_bbc`, `captions.lint { preset: "broadcast.bbc" }` |
| `dcmp-accessible-captions` | Speaker IDs + non-speech descriptions | `captions.transform_text`, `captions.replace_cues`, `captions.lint { preset: "access.dcmp" }`, `presets.audit_dcmp` |
| `remotion-motion-graphics` | Render a local Remotion composition | `remotion-studio/scripts/render.mjs`, `media.import_and_place` |
| `setup-asset-library` | Create and index the asset library | `assets.provider_status`, `assets.scaffold_folders`, `assets.ingest`, `assets.search` |
| `timeline-qa-and-fix` | Audit and fix timeline issues | `audit_timeline`, `clip.move/trim/ripple_delete`, `media.check_paths`, `captions.*`, `audio.*` |
| `recover-uncertain-operation` | Safely resolve `HOST_RECOVERY_REQUIRED` | `get_state_snapshot { include_graph: true }`, `recovery.status`, `recovery.acknowledge` |
| `new-project-from-scratch` | Set up a new project | `project.get_settings/update_settings`, `sequence.create`, `track.add`, `marker.add_chapter_points`, `clip.add` |

## Recovery checklist

1. Read `code`, `details.token`, `details.tool`, `details.expected_revision`, `details.last_known_revision`.
2. `vizpex.get_state_snapshot { include_graph: true }` and `vizpex.recovery.status`.
3. Compare the graph with the pending record: did the mutation land? (revision, clips, captions, markers).
4. Decide: keep the landed state, or undo/rollback (admin) / apply a corrected edit.
5. `vizpex.recovery.acknowledge { token, note }` — single-use token; mutations resume immediately.

## Notes on helper scripts

- All scripts print a single JSON object, exit non-zero on failure and accept argument arrays (no shell strings). Set `VIZPEX_PYTHON` to choose the interpreter.
- Optional dependencies: `faster-whisper` (transcription), `Pillow` (diff sheets, colour preview, cutout output), `numpy`, `opencv-python-headless` (GrabCut), `rembg` + `onnxruntime` (U²-Net cutouts), `scenedetect` (scene detection). Missing libs yield `DEPENDENCY_MISSING`; FFmpeg/PySceneDetect fallbacks are used where available.
- `scripts/check_python.py --json` reports interpreter version, script presence and optional libraries.
