# Vizpex tools cheatsheet (855 tools, 18 domains)

All tools are called as `vizpex.invoke_tool { "tool": "<name>", "arguments": { … } }`. Project-mutating tools (`side_effect: "project"`) always take `expected_revision`. Argument names below are the common ones; use `vizpex.search_tools { query, include_schema: true }` for the full schema.

## Always-on meta tools (5)

| Tool | Purpose |
| --- | --- |
| `vizpex.verify_connection` | Readiness check: adapter, FFmpeg, Python, registry, recovery, assets. |
| `vizpex.get_state_snapshot` | Compact project state (`include_graph`, `include_audit`). |
| `vizpex.audit_timeline` | Audit timeline against a preset (`sequence_id`, `preset`, `check_media_exists`, `max_issues`, `gap_threshold_sec`, `skip_captions`). |
| `vizpex.search_tools` | Search 855 tools (`query`, `domain`, `category`, `side_effect`, `limit`, `include_schema`, `profile`). |
| `vizpex.invoke_tool` | Execute a tool (`tool`, `arguments`, `idempotency_key`, `profile`, `client`). |

## project (7) — readonly

`vizpex.project.get_graph`, `get_revision`, `get_settings`, `update_settings` (project), `list_sequences`, `get_sequence`, `list_clips`.

## sequence (6)

`vizpex.sequence.create` (project), `update`, `activate`, `duplicate`, `set_in_out` (all project), `delete` (project, **admin**).

## track (8) — project

`vizpex.track.add`, `update`, `set_locked`, `set_muted`, `set_hidden`, `set_level`, `remove`, `list` (readonly).

## clip (290)

Base tools: `vizpex.clip.get`, `add`, `add_title`, `add_audio`, `update`, `remove`, `duplicate`, `move`, `trim`, `split`, `ripple_delete`, `link_proxy`, `add_effect`, `remove_effect`, `list_effects`, `list_keyframes`, `get_keyframe_value`, `fit_to_preset`.

Generated property tools: for each property below there are `vizpex.clip.set_<prop>`, `vizpex.clip.nudge_<prop>` and `vizpex.clip.reset_<prop>` (plus `set_property`):

`position_x`, `position_y`, `scale`, `scale_x`, `scale_y`, `rotation_deg`, `anchor_x`, `anchor_y`, `skew_x_deg`, `skew_y_deg`, `rotate_x_deg`, `rotate_y_deg`, `perspective_px`, `z_position_px`, `crop_top`, `crop_bottom`, `crop_left`, `crop_right`, `corner_radius_px`, `opacity`, `brightness`, `contrast`, `saturation`, `exposure`, `temperature`, `tint`, `vibrance`, `highlights`, `shadows`, `whites`, `blacks`, `gamma`, `hue`, `lift`, `sharpen`, `blur_px`, `vignette`, `grain`, `fade`, `glow_strength`, `chromatic_aberration`, `pixelate_size`, `stroke_width_px`, `shadow_opacity`, `shadow_blur_px`, `background_opacity`, `volume_db`, `pan`, `pitch_semitones`, `fade_in_sec`, `fade_out_sec`, `lowpass_hz`, `highpass_hz`, `dehum_hz`, `compression_threshold_db`, `compression_ratio`, `reverb_mix`, `delay_ms`, `stereo_width`, `ducking_db`, `motion_blur_shutter`, `time_offset_sec`, `frame_hold`, `frame_blend`, `font_size_px`, `font_weight`, `letter_spacing_px`, `line_height`, `max_width_pct`, `padding_x_px`, `padding_y_px`, `position_y_pct`, `highlight_scale`, `animation_duration_frames`, `blend_mode`, `fit_mode`, `flip_mode`, `mask_shape`, `mask_invert`, `speed_interpolation`, `audio_channel_mode`, `audio_fade_shape`, `keyframe_default_interpolation`, `input_color_space`, `direction`, `loop_mode`, `vertical_anchor`, `horizontal_anchor`, `text_align`, `caption_animation`, `motion_blur_mode`, `denoise_mode`, `stabilization_mode`, `rolling_shutter_correction`, `color_range`, `proxy_quality`, plus `speed` / `duration` / `enabled` / `title_text`.

## keyframe (170)

Generic tools: `list`, `set`, `set_bezier_easing`, `shift_all`, `remove`, `clear`, `animate_in`, `animate_out`.

Per-property tools for 27 keyframeable properties (`position_x`, `position_y`, `scale`, `scale_x`, `scale_y`, `rotation_deg`, `anchor_x`, `anchor_y`, `corner_radius_px`, `opacity`, `brightness`, `contrast`, `saturation`, `exposure`, `temperature`, `tint`, `hue`, `sharpen`, `blur_px`, `vignette`, `glow_strength`, `chromatic_aberration`, `stroke_width_px`, `volume_db`, `pan`, `pitch_semitones`, `font_size_px`):

`vizpex.keyframe.set_<prop>`, `remove_<prop>`, `clear_<prop>`, `shift_<prop>`, `scale_values_<prop>`, `ease_<prop>` (plus `shift_all`).

Keyframe times are **clip-local seconds**. Easing: `linear`, `hold`, `ease_in`, `ease_out`, `ease_in_out`, `bezier`.

## transition (119)

Generic: `apply`, `list`, `get`, `remove` (takes `transition_id`), `clear_all`, `clear_at_clip`, `transition_at`.

56 xfade types, each with `vizpex.transition.apply_<type>` and `vizpex.transition.clear_<type>`:

`fade`, `fadeblack`, `fadewhite`, `fadegrays`, `fadefast`, `fadeslow`, `wipeleft`, `wiperight`, `wipeup`, `wipedown`, `wipetl`, `wipetr`, `wipebl`, `wipebr`, `slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`, `smoothup`, `smoothdown`, `circlecrop`, `rectcrop`, `circleopen`, `circleclose`, `vertopen`, `vertclose`, `horzopen`, `horzclose`, `dissolve`, `pixelize`, `radial`, `distance`, `diagtl`, `diagtr`, `diagbl`, `diagbr`, `hlslice`, `hrslice`, `vuslice`, `vdslice`, `hblur`, `squeezeh`, `squeezev`, `zoomin`, `hlwind`, `hrwind`, `vuwind`, `vdwind`, `coverleft`, `coverright`, `coverup`, `coverdown`, `revealleft`, `revealright`.

`apply_<type>` requires `from_clip_id`; `to_clip_id` defaults to the next clip on the same track. Applying upserts by `(from_clip_id, to_clip_id)`.

## audio (79)

`list_tracks`, `get_chain`, `apply_voice_preset`, `apply_music_preset`, `apply_sfx_preset`, `apply_podcast_preset`, `apply_preset`, `reset_chain`, `set_filter`, `set_eq`, `set_compressor`, `set_denoise`, `set_limiter`, `set_loudness_target`, `duck_music_under_dialogue`, `set_gain`, `set_pan`, `set_muted`, `mix_summary`.

Per-property `vizpex.audio.set_/nudge_/reset_<prop>`: `highpass_hz`, `lowpass_hz`, `peq_freq_hz`, `peq_gain_db`, `peq_q`, `deesser`, `denoise_db`, `compressor_threshold_db`, `compressor_ratio`, `compressor_attack_ms`, `compressor_release_ms`, `limiter_ceiling_db`, `duck_amount_db`, `duck_attack_ms`, `duck_release_ms`, `stereo_width`, `reverb_mix`, `delay_ms`, `exciter`, `loudness_target_lufs` (nudge/reset for the 20 numeric ones; plus `set_filter`, `set_eq`, `set_compressor`, `set_denoise`, `set_limiter`, `set_loudness_target`, `set_gain`, `set_pan`, `set_muted`).

## captions (82)

Base: `get_style`, `set_style`, `apply_style_preset`, `list_style_presets`, `reset_all`, `fit_style_to_preset`, `list`, `get_cues`, `replace_cues`, `append_cues`, `import_text`, `import_file`, `shift`, `clear`, `transform_text`, `rewrap_lines`, `lint`, `stats`, `export_text`, `export_file`, `transcribe`.

Style property tools `set_/nudge_/reset_<prop>` (22 reset, 21 set, 20 nudge): `font_size_px`, `font_weight`, `stroke_width_px`, `shadow_opacity`, `shadow_offset_x_px`, `shadow_offset_y_px`, `shadow_blur_px`, `background_opacity`, `position_y_pct`, `max_width_pct`, `line_height`, `letter_spacing_px`, `word_spacing_px`, `words_per_page`, `corner_radius_px`, `padding_x_px`, `padding_y_px`, `animation_duration_frames`, `spring_damping`, `spring_stiffness`, plus `set_style`/`reset_style`/`reset_all`.

`vizpex.captions.lint` arguments: `preset`, `sequence_id`, `max_cps_override`, `shot_changes_sec`.

## media (21)

`probe`, `check_paths`, `make_proxy`, `transcode`, `normalize`, `normalize_audio_wav`, `extract_frame`, `extract_frames`, `contact_sheet`, `waveform_image`, `analyze_loudness`, `check_loudness_for_preset`, `normalize_loudness`, `detect_silence`, `detect_scene_cuts`, `xfade`, `prores_4444_alpha`, `burn_subtitles`, `export_preset`, `verify_file`, `import_and_place`.

## presets (22)

For each slug `reels_tiktok_shorts`, `youtube_landscape`, `square_feed`, `netflix`, `bbc`, `dcmp`:
`vizpex.presets.export_<slug>`, `vizpex.presets.check_captions_<slug>`, `vizpex.presets.audit_<slug>`.

Generic: `vizpex.presets.recommend`, `vizpex.presets.safe_area`, `vizpex.presets.export`, `vizpex.presets.audit`.

## assets (12)

`stats`, `search`, `get`, `list_catalog`, `layout`, `scaffold_folders`, `ingest`, `provider_status`, `fetch_stock`, `sfx_align`, `sfx_place_aligned`, `reload`.

## workflows (11)

All under the `workflows` domain with `refclone` sub-namespace:

`vizpex.workflows.refclone.start`, `.analyze`, `.set_output`, `.plan`, `.apply_plan`, `.diff_pass`, `.status`, `.get`, `.list`, `.abort`, `vizpex.workflows.export_for_preset`.

## timecode (6)

`to_frames`, `from_frames`, `seconds_to_timecode`, `timecode_to_seconds`, `info`, `convert`.

## marker (4)

`add`, `remove`, `list`, `add_chapter_points`.

## checkpoint (5)

`create`, `list` (editor); `rollback`, `undo`, `redo` (**admin**).

## recovery (2)

`vizpex.recovery.status` (readonly), `vizpex.recovery.acknowledge` (editor).

## system (4) — readonly

`info`, `list_presets`, `get_preset`, `list_domains`.

## admin (7) — admin profile only

`factory_reset`, `unlock_all_tracks`, `relink_media`, `purge_sequence_content`, `bulk_rename_clips`, `acknowledge_all_recoveries`, `unlock_and_remove_clip`.

## Side effects

- `none` (72 tools): pure reads/computations, no revision needed.
- `filesystem` (34 tools): read/write files via FFmpeg/Python scripts or create refclone sessions — no project revision needed.
- `project` (749 tools): mutate the project graph; require `expected_revision`, are blocked while a recovery record is pending, and are verified with post-edit readback.
