# Delivery presets reference

Six immutable presets are defined in `src/presets/presets.ts` and exposed through `vizpex.system.list_presets`, `vizpex.system.get_preset`, the `vizpex.presets.*` tools and the resource `vizpex://presets`. Values below are the implementation values.

| Preset | Label | Frame | Video | Audio | Safe area |
| --- | --- | --- | --- | --- | --- |
| `social.reels_tiktok_shorts` | Reels / TikTok / Shorts | 1080×1920 9:16, 30 fps (60 option) | H.264 yuv420p MP4, bt709, ~12 Mbps | AAC 48 kHz stereo, 256 kbps, **−14 LUFS ±1 LU, −1 dBTP** | top 14%, bottom 22%, left 0%, right 15% |
| `social.youtube_landscape` | YouTube Landscape | 1920×1080 16:9, 30 fps (24/60, 4K option) | H.264 yuv420p MP4, bt709, ~16 Mbps | AAC 48 kHz stereo, 320 kbps, −14 LUFS ±1, −1 dBTP | 5% all sides, 90% title-safe |
| `social.square_feed` | Square Feed | 1080×1080 1:1, 30 fps | H.264 yuv420p MP4, bt709, ~10 Mbps | AAC 48 kHz stereo, 256 kbps, −14 LUFS ±1, −1 dBTP | 5% all sides, 90% title-safe |
| `broadcast.netflix` | Netflix Broadcast Delivery | 3840×2160 16:9, 24 fps (23.976/24/25/29.97/30; 1080p option) | ProRes yuv422p10le MOV, bt709 | PCM s24le 48 kHz stereo, **−27 LKFS ±2 LU, −2 dBTP** | 5% all sides, 90% title-safe |
| `broadcast.bbc` | BBC Broadcast Delivery | 1920×1080 16:9, 25 fps (30 option) | H.264 yuv420p MP4, bt709, ~50 Mbps | PCM s24le 48 kHz stereo, **−23 LUFS ±0.5 LU, −1 dBTP** | 5% all sides, 90% title-safe |
| `access.dcmp` | DCMP Captioned Media | 1920×1080 16:9, 30 fps (23.976–30) | H.264 yuv420p MP4, bt709, ~16 Mbps | AAC 48 kHz stereo, 320 kbps, −23 LUFS ±2, −2 dBTP | 5% all sides, 90% title-safe |

## Caption rules per preset

| Preset | CPS | Words / line or cue | Lines | Chars/line | Cue duration | Gap | WPM | Special |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `social.reels_tiktok_shorts` | ≤ 35 | **max 3 words per line**, max 3 words per cue | 1 | 24 | 0.2–2.5 s | 0 | – | Burned-in, bold kinetic word-by-word, centered in safe zone. |
| `social.youtube_landscape` | ≤ 20 | – | 2 | 42 | 0.5–7 s | 0 | – | Sidecar SRT/VTT, not burned in. |
| `social.square_feed` | ≤ 20 | max 8 words per cue | 2 | 32 | 0.5–6 s | 0 | – | Burned-in. |
| `broadcast.netflix` | ≤ 20 (17 kids override) | – | 2 | 42 | 0.833–7 s | ≥ 0.083 s | – | Sidecars SRT/VTT/ASS, do not bridge shot changes. |
| `broadcast.bbc` | ≤ 17 | – | 2 | 37 | 0.8–7 s | ≥ 0.08 s | **160–180 WPM** (target 170) | Sidecars SRT/VTT/ASS, high contrast. |
| `access.dcmp` | ≤ 17 | – | 3 | 32 | 0.8–7 s | ≥ 0.08 s | **150–180 WPM** (target 160) | `require_speaker_ids: true`, `require_non_speech_descriptions: true`. |

DCMP speaker-ID pattern accepted by the linter: `^[A-Z][A-Z0-9 .&'()/_-]{0,31}:\s+` (for example `HOST: Welcome back.`). Non-speech descriptions are bracketed, e.g. `[door creaks]`.

## Aliases

`resolvePresetId` accepts short aliases: `reels`, `tiktok`, `shorts`, `vertical`, `youtube`, `landscape`, `square`, `netflix`, `bbc`, `dcmp` (and the full ids and slugs). Use `vizpex.presets.recommend { aspect, platform, needs_captions }` or `vizpex.presets.safe_area { preset }` to inspect pixel rectangles.

## Safe areas

`safeRectForPreset(preset)` returns percentage insets; `safeRectPixels(preset)` converts them to the preset frame. `isRectInsideSafeArea(preset, rect)` checks placement. For Reels/TikTok/Shorts keep text, captions and CTAs out of:

- top 14% (app header),
- bottom 22% (caption/CTA UI),
- right 15% (engagement buttons).

`vizpex.audit_timeline` flags caption tracks and title clips that intrude into the preset safe area.

## Tool surface

- `vizpex.system.list_presets` and `vizpex.system.get_preset { preset }`; resource `vizpex://presets` / `vizpex://presets/{presetId}`.
- `vizpex.presets.safe_area { preset }`.
- `vizpex.presets.check_captions_<slug>`, `vizpex.presets.audit_<slug>`, `vizpex.presets.export_<slug>` for slugs `reels_tiktok_shorts`, `youtube_landscape`, `square_feed`, `netflix`, `bbc`, `dcmp`.
- Generic `vizpex.presets.audit { preset, sequence_id?, input_path?, check_media_exists? }`, `vizpex.presets.export { input_path, output_path, preset, crf?, burn_subtitles_path?, loudnorm? }`.
- `vizpex.media.check_loudness_for_preset`, `vizpex.media.normalize_loudness`, `vizpex.media.verify_file`.
- `vizpex.workflows.export_for_preset` — export + verification + loudness report.

## Audit codes (common)

Caption lint (`src/presets/compliance.ts`): `cue.too_fast` (CPS), `cue.wpm_high`, `cue.wpm_low`, `cue.too_many_lines`, `cue.line_too_long`, `cue.too_many_words`, `cue.duration_short`, `cue.duration_long`, `cue.gap_short`, `cue.overlap`, `cue.missing_speaker_id`, `cue.missing_non_speech_description`, plus contrast/legibility warnings. Loudness check reports integrated LUFS and true-peak deviations against the preset target/tolerance.

## Typical delivery recipe

1. Edit timeline; set captions with `vizpex.captions.fit_style_to_preset { preset }` and `vizpex.captions.lint { preset }`.
2. `vizpex.presets.audit { preset, sequence_id }` → fix all errors.
3. `vizpex.workflows.export_for_preset { input_path, output_path, preset, burn_subtitles_path?, crf?, loudnorm? }`.
4. `vizpex.presets.audit { preset, input_path: "<export>" }` → confirm loudness, decode and format checks.
