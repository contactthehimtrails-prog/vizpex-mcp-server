import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export interface PromptRegistrationInfo {
  name: string;
  title: string;
  description: string;
  args: string[];
}

const PROTOCOL = `How to work with this server:
- Always start with vizpex.verify_connection, then vizpex.get_state_snapshot to learn the active sequence and current revision.
- Discover tools with vizpex.search_tools and execute them with vizpex.invoke_tool {"tool": "<name>", "arguments": {...}}.
- Every project-mutating tool needs expected_revision (from the latest snapshot or edit result). On REVISION_CONFLICT re-read state and replan; never guess.
- On HOST_RECOVERY_REQUIRED stop mutating, inspect state, then acknowledge with vizpex.recovery.acknowledge and the returned token.
- Use vizpex.audit_timeline before and after edits to verify the result.`;

function userMessage(text: string): { role: 'user'; content: { type: 'text'; text: string } } {
  return { role: 'user', content: { type: 'text', text } };
}

function lines(...parts: Array<string | null | undefined | false>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '').join('\n');
}

export const PROMPT_CATALOG: PromptRegistrationInfo[] = [
  { name: 'reference-clone-master', title: 'Reference clone master (v2)', description: 'Run the mandatory reference-clone-master v2 workflow: deep reference analysis, hybrid Remotion/editor routing, then 3 side-by-side visual diff passes.', args: ['reference_path', 'goal', 'preset', 'output_video_path'] },
  { name: 'reels-short-from-brief', title: 'Reels / TikTok / Shorts from a brief', description: 'Build a vertical short from a creative brief with safe-area aware captions and a delivery export.', args: ['brief', 'footage_paths', 'duration_sec'] },
  { name: 'kinetic-captions-pass', title: 'Kinetic captions pass', description: 'Transcribe, style as 1–3 word kinetic captions, fit the safe area and lint against the delivery preset.', args: ['preset', 'style_preset', 'media_path'] },
  { name: 'color-match-shot', title: 'Colour match a shot to a reference frame', description: 'Match colour and luminance of a clip to a reference image/video with the match_color.py pipeline and clip colour tools.', args: ['clip_id', 'reference_path'] },
  { name: 'cutout-subject-composite', title: 'Cutout subject composite', description: 'Cut out a subject, layer it over a background with headline and CTA using Remotion and editor patches.', args: ['subject', 'clip_id', 'background_idea'] },
  { name: 'audio-finishing-mix', title: 'Audio finishing mix', description: 'Finish dialogue, music ducking, SFX peak alignment and loudness to the preset target.', args: ['preset', 'track_id'] },
  { name: 'deliver-netflix', title: 'Netflix broadcast delivery', description: 'Prepare, caption-lint, encode and verify a broadcast deliverable at −27 LKFS / −2 dBTP.', args: ['input_path', 'sequence_id', 'output_path'] },
  { name: 'deliver-bbc', title: 'BBC broadcast delivery', description: 'Prepare, caption-lint, encode and verify a UK broadcast deliverable at −23 LUFS with 160–180 WPM captions.', args: ['input_path', 'sequence_id', 'output_path'] },
  { name: 'dcmp-accessible-captions', title: 'DCMP accessible captions', description: 'Add speaker IDs and [bracketed] non-speech descriptions, style captions accessibly and lint for DCMP delivery.', args: ['sequence_id'] },
  { name: 'remotion-motion-graphics', title: 'Remotion motion graphics', description: 'Create a motion-graphics composition with the Remotion studio components and render it locally.', args: ['concept', 'composition'] },
  { name: 'setup-asset-library', title: 'Set up the asset library', description: 'Scaffold the 30 leaf folders, explore the 97-entry starter catalog, ingest media into assets_manifest.json v2.0 and learn SFX peak alignment.', args: ['asset_root'] },
  { name: 'timeline-qa-and-fix', title: 'Timeline QA and fix', description: 'Audit the timeline for gaps, overlaps, out-of-bounds clips, safe-area violations, caption errors and missing media, then fix them.', args: ['preset', 'sequence_id'] },
  { name: 'recover-uncertain-operation', title: 'Recover from an uncertain host operation', description: 'Handle HOST_RECOVERY_REQUIRED safely: inspect state, decide whether the operation applied, acknowledge and resume.', args: ['operation_id'] },
  { name: 'new-project-from-scratch', title: 'New project from scratch', description: 'Create a project, sequence, tracks, timeline, captions and export for a chosen delivery preset.', args: ['name', 'preset', 'fps'] },
];

export function registerVizpexPrompts(server: McpServer): void {
  server.registerPrompt(
    'reference-clone-master',
    {
      title: 'Reference clone master (v2)',
      description: 'Mandatory reference-clone-master v2 workflow: Phase A deep analysis, Phase B hybrid routing, Phase C 3 side-by-side visual diff passes (LEFT reference / RIGHT output at 6 timestamps).',
      argsSchema: {
        reference_path: z.string().describe('Local path to the reference video.'),
        goal: z.string().optional().describe('What the output should achieve (message, style, pacing).'),
        preset: z.string().optional().describe('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        output_video_path: z.string().optional().describe('Where the rendered output cut should be written.'),
      },
    },
    (args) => ({
      description: 'reference-clone-master v2 workflow',
      messages: [
        userMessage(
          lines(
            `Run the reference-clone-master v2 workflow for the reference video: ${args.reference_path}`,
            args.goal ? `Creative goal: ${args.goal}` : 'Creative goal: match the reference style, pacing, typography and audio feel as closely as possible while keeping the content original.',
            args.preset ? `Target delivery preset: ${args.preset}` : 'Target delivery preset: social.reels_tiktok_shorts (reels) unless the reference framing clearly calls for another preset.',
            '',
            'This workflow is mandatory and has three phases. Do not skip Phase A or the 3 Phase C passes.',
            '',
            'PHASE A — DEEP REFERENCE ANALYSIS',
            '1. Call vizpex.workflows.refclone.start with reference_path, goal, preset and (if given) output_video_path. Keep the returned session_id.',
            '2. Call vizpex.workflows.refclone.analyze {session_id, deep: true}. Read shot list, cut times, per-shot palette and brightness, loudness and beats (hook/body/cta). Only pass transcribe: true when you need the spoken words (it runs local faster-whisper and is slower).',
            '3. Summarise the reference: hook structure in the first 3 seconds, average shot length, camera motion, palette, caption style and audio energy.',
            '',
            'PHASE B — HYBRID ROUTING PLAN',
            '4. Call vizpex.workflows.refclone.plan {session_id}. Review every routing decision: beats that need motion graphics/captions/subject layering go to Remotion compositions (HookAndCTACard, KineticCaptions, LayeredSubjectScene, SpringCameraRigDemo); cuts, transforms, transitions, audio and captions go to editor patches.',
            '5. Review the plan and source choice with the user. apply_plan places the reference video itself, not selected replacement assets; do not apply unless the user explicitly approves this. After approval read the current revision, then call vizpex.workflows.refclone.apply_plan {session_id, expected_revision, confirm_reference_assembly: true}. Heuristic transitions are off unless separately requested. Remotion compositions are returned as a queue, not automatically rendered or applied.',
            '6. Render every queued Remotion composition (see vizpex://remotion/compositions for commands: cd remotion-studio && node scripts/render.mjs --composition <id> --props <props.json> --out <out.mp4>). If Remotion is unavailable, produce the equivalent beats with editor title/caption/transform tools.',
            '7. Assemble the rendered outputs on the output sequence, set the session output video path (vizpex.workflows.refclone.set_output), and render the full cut (media.export_preset or the Remotion render) to the session output path.',
            '',
            'PHASE C — SIDE-BY-SIDE VISUAL DIFF LOOP (3 PASSES REQUIRED)',
            `8. For pass 1..3: call vizpex.workflows.refclone.diff_pass {session_id, output_video, notes}. It produces visual_diff.jpg with LEFT = reference and RIGHT = output at ${6} timestamps plus SSIM/colour/luminance metrics.`,
            '9. Open and actually inspect visual_diff.jpg (use vizpex://workflows/refclone/{sessionId} or the returned artifact path). Compare framing, crop, subject size, text placement, colour, brightness and timing at each timestamp.',
            '10. Fix the largest deviations with editor tools (clip transforms/crops/colour, transitions, captions, audio) or Remotion props, re-render, then run the next pass with notes describing what changed.',
            '11. After 3 passes, call vizpex.workflows.refclone.status and report: match quality per timestamp, remaining differences, artifact paths (visual_diff_pass_1..3.jpg) and delivery readiness.',
            '',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'reels-short-from-brief',
    {
      title: 'Reels / TikTok / Shorts from a brief',
      description: 'Plan and build a vertical short (1080x1920) with kinetic captions, sound design and a preset-compliant export.',
      argsSchema: {
        brief: z.string().describe('Creative brief: topic, audience, tone, key message and CTA.'),
        footage_paths: z.string().optional().describe('Comma-separated local paths to footage, images or audio.'),
        duration_sec: z.string().optional().describe('Target duration in seconds (default 30).'),
      },
    },
    (args) => ({
      description: 'Build a vertical short from a brief',
      messages: [
        userMessage(
          lines(
            `Create a vertical short for Reels/TikTok/Shorts from this brief: ${args.brief}`,
            args.footage_paths ? `Available local footage/assets: ${args.footage_paths}` : 'No footage paths were supplied: first ask whether to use local files or search the asset library (vizpex.assets.search).',
            `Target duration: ${args.duration_sec ?? '30'} seconds.`,
            '',
            'Steps:',
            '1. vizpex.verify_connection and vizpex.get_state_snapshot. Make sure a 9:16 sequence exists (vizpex.sequence.create {name, width: 1080, height: 1920, fps: 30}) and is active.',
            '2. Inspect media with vizpex.media.probe. If a 16:9 source is used, plan the crop/zoom so the subject stays centred (clip.crop_* / transform tools).',
            '3. Structure: hook in the first 1.5–3 s, fast body with cuts every 1.5–3 s, CTA at the end. Place clips with vizpex.media.import_and_place or vizpex.clip.add, trim with clip.trim, and add transitions (vizpex.transition.apply_*) sparingly on beat.',
            '4. Captions: transcribe locally with vizpex.captions.transcribe {media_path, import_to_timeline: true, expected_revision}, then vizpex.captions.apply_style_preset {preset: "reels_kinetic"}, vizpex.captions.fit_style_to_preset {preset: "social.reels_tiktok_shorts"} and vizpex.captions.lint {preset: "social.reels_tiktok_shorts"}.',
            '5. Keep captions and text inside the safe area: top 14%, bottom 22% and right 15% must stay clear (vizpex.presets.safe_area {preset: "social.reels_tiktok_shorts"}).',
            '6. Audio: add music/SFX from the asset library (vizpex.assets.sfx_align + vizpex.assets.sfx_place_aligned to land whooshes/impacts on cuts), duck music under dialogue (vizpex.audio.duck_music_under_dialogue), target −14 LUFS.',
            '7. Render a master, export with vizpex.presets.export_reels_tiktok_shorts, then run vizpex.presets.audit_reels_tiktok_shorts with the rendered file and report audit results and the output path.',
            '',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'kinetic-captions-pass',
    {
      title: 'Kinetic captions pass',
      description: 'Transcribe, style, fit and lint 1–3 word kinetic captions for a delivery preset.',
      argsSchema: {
        preset: z.string().optional().describe('Delivery preset id or alias (default reels).'),
        style_preset: z.string().optional().describe('Caption style preset: reels_kinetic, tiktok_pop, youtube_clean, netflix_box, bbc_box, dcmp_accessible, podcast_minimal.'),
        media_path: z.string().optional().describe('Local media file to transcribe (omit to restyle existing timeline captions).'),
      },
    },
    (args) => ({
      description: 'Kinetic captions pass',
      messages: [
        userMessage(
          lines(
            `Run a kinetic captions pass for preset ${args.preset ?? 'social.reels_tiktok_shorts'} using style preset ${args.style_preset ?? 'reels_kinetic'}.`,
            args.media_path ? `Transcribe ${args.media_path} with vizpex.captions.transcribe (import_to_timeline: true, expected_revision from snapshot).` : 'Use the existing timeline captions (vizpex.captions.get_cues).',
            'Steps:',
            '1. vizpex.get_state_snapshot for the revision and active sequence.',
            '2. Import transcript (if media_path) then normalize text: vizpex.captions.transform_text, vizpex.captions.rewrap_lines, remove filler words when the style allows.',
            '3. Style: vizpex.captions.apply_style_preset, then vizpex.captions.fit_style_to_preset for the delivery preset. For vertical social keep 1–3 words per page (words_per_page 2), bold weight, strong stroke, active-word highlight.',
            '4. Check position and size against vizpex.presets.safe_area: captions must sit inside the safe rect. Adjust with vizpex.captions.set_position_y_pct / set_font_size_px / set_max_width_pct.',
            '5. Lint: vizpex.captions.lint {preset, sequence_id} and fix every error (CPS, WPM, line count, duration, overlaps).',
            '6. Export sidecars if required by the preset: vizpex.captions.export_file {format: "srt" | "vtt"}.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'color-match-shot',
    {
      title: 'Colour match a shot to a reference frame',
      description: 'Match colour and luminance of a clip to a reference image/video.',
      argsSchema: {
        clip_id: z.string().describe('Clip id to grade.'),
        reference_path: z.string().optional().describe('Reference image or video path.'),
      },
    },
    (args) => ({
      description: 'Colour match a shot',
      messages: [
        userMessage(
          lines(
            `Colour match clip ${args.clip_id} to reference ${args.reference_path ?? '(ask the user, or extract a still from the reference with vizpex.media.extract_frame)'}.`,
            'Steps:',
            '1. vizpex.get_state_snapshot for revision and clip lookup (vizpex.clip.get or project graph).',
            '2. Extract a representative frame from the clip (vizpex.media.extract_frame) and from the reference if it is a video.',
            '3. Run the local colour-match helper: python3 scripts/match_color.py --input <clip_frame.jpg> --reference <reference_frame.jpg> --output <graded_preview.jpg> --json. Review the reported lift/gamma/gain, saturation, temperature and contrast offsets and the output preview.',
            '4. Apply the matching adjustments with the clip colour tools (vizpex.clip.set_temperature, set_tint, set_exposure, set_contrast, set_highlights, set_shadows, set_saturation, set_vibrance, set_lut etc.) using expected_revision.',
            '5. Re-extract a frame and compare visually; iterate once or twice. Report the tools used, final values and preview paths.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'cutout-subject-composite',
    {
      title: 'Cutout subject composite',
      description: 'Cut out a subject with rembg and composite it over a new background with headline and CTA.',
      argsSchema: {
        subject: z.string().describe('What/who to isolate (e.g. "the presenter", "the coffee cup").'),
        clip_id: z.string().optional().describe('Source clip containing the subject.'),
        background_idea: z.string().optional().describe('Background style or asset description.'),
      },
    },
    (args) => ({
      description: 'Cutout subject composite',
      messages: [
        userMessage(
          lines(
            `Create a subject cutout composite for: ${args.subject}.${args.clip_id ? ` Source clip: ${args.clip_id}.` : ''}${args.background_idea ? ` Background idea: ${args.background_idea}.` : ''}`,
            'Steps:',
            '1. vizpex.get_state_snapshot. Extract a clean frame of the subject with vizpex.media.extract_frame (choose a frame where the subject is fully visible and well lit).',
            '2. Run: python3 scripts/cutout_subject.py --input <frame.jpg> --output <subject_cutout.png> --json (uses local rembg/u2net; no paid APIs). Inspect the alpha cutout.',
            '3. Optional cleanup: crop/scale with the Remotion LayeredSubjectScene or an editor image layer placed on a track above the background.',
            '4. Background: use a footage/texture from the asset library (vizpex.assets.search) or a solid/gradient colour layer. Keep the palette consistent with the reference (vizpex://presets).',
            '5. Build the composite: either (a) place background on V1 and cutout PNG on V2 with clip.transform_scale/position keyframes and a drop shadow, or (b) author props for LayeredSubjectScene and render locally with Remotion.',
            '6. Add a bold hook headline (Remotion HookAndCTACard or vizpex.clip.add_title) inside the preset safe area; check with vizpex.presets.safe_area.',
            '7. Export a preview frame and verify composition. Report artifact paths and remaining issues.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'audio-finishing-mix',
    {
      title: 'Audio finishing mix',
      description: 'Balance dialogue, music and SFX, then normalize loudness to the preset target.',
      argsSchema: {
        preset: z.string().optional().describe('Delivery preset id or alias (default reels).'),
        track_id: z.string().optional().describe('Dialogue track id.'),
      },
    },
    (args) => ({
      description: 'Audio finishing mix',
      messages: [
        userMessage(
          lines(
            `Finish the audio mix for preset ${args.preset ?? 'social.reels_tiktok_shorts'}.`,
            args.track_id ? `Dialogue track: ${args.track_id}.` : 'Identify the dialogue track from vizpex.audio.list_tracks.',
            'Steps:',
            '1. vizpex.get_state_snapshot. List audio tracks (vizpex.audio.list_tracks) and read the mix summary (vizpex.audio.mix_summary).',
            '2. Dialogue chain: vizpex.audio.apply_voice_preset on the dialogue track; remove rumble with high-pass, de-ess if sibilant, compress 3:1 with ~3 dB gain reduction.',
            '3. Music: apply_music_preset, set its level about 18–22 dB under dialogue, then vizpex.audio.duck_music_under_dialogue.',
            '4. SFX: find aligned SFX with vizpex.assets.sfx_align {target_sec, query} and place with vizpex.assets.sfx_place_aligned so peaks land on cuts. Keep SFX peaks around dialogue level, not above.',
            '5. Measure: vizpex.media.analyze_loudness on the sequence master. Normalize with vizpex.media.normalize_loudness to the preset target (reels −14 LUFS, Netflix −27 LKFS, BBC −23 LUFS) and true-peak ceiling.',
            '6. Verify with vizpex.media.check_loudness_for_preset and report the loudness report, peak levels and any remaining issues.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'deliver-netflix',
    {
      title: 'Netflix broadcast delivery',
      description: 'Prepare and verify a Netflix-style broadcast deliverable: −27 LKFS ±2 LU, −2 dBTP, 2-line boxed captions, CPS compliant.',
      argsSchema: {
        input_path: z.string().optional().describe('Rendered master file to encode.'),
        sequence_id: z.string().optional().describe('Sequence to audit.'),
        output_path: z.string().optional().describe('Destination path for the deliverable.'),
      },
    },
    (args) => ({
      description: 'Netflix broadcast delivery',
      messages: [
        userMessage(
          lines(
            'Prepare a Netflix broadcast delivery package.',
            args.sequence_id ? `Sequence: ${args.sequence_id}.` : '',

            args.input_path ? `Rendered master: ${args.input_path}.` : '',

            args.output_path ? `Deliverable output: ${args.output_path}.` : '',
            'Targets (see vizpex://presets): 1920x1080 (or 3840x2160) at 23.976/24/25/29.97/30 fps, H.264 High or ProRes, audio −27 LKFS ±2 LU integrated, true peak ≤ −2 dBTP, caption speed ≤ 20 CPS (or caller-supplied override), max 2 lines, high-contrast boxed captions, captions synced to dialogue and shot changes.',
            'Steps:',
            '1. vizpex.get_state_snapshot and vizpex.audit_timeline {preset: "broadcast.netflix"}. Fix every error.',
            '2. Captions: vizpex.captions.get_cues; fix overlaps, reading speed and line count; vizpex.captions.fit_style_to_preset {preset: "broadcast.netflix"}; vizpex.captions.apply_style_preset {preset: "netflix_box"}; vizpex.captions.lint {preset: "broadcast.netflix", shot_changes_sec: <cut times>}.',
            '3. Export sidecars: vizpex.captions.export_file {format: "srt"} (and .vtt if requested).',
            '4. Encode: vizpex.presets.export_netflix {input_path, output_path, loudnorm: "two-pass", crf: 16..18}. If no master is rendered yet, render one first (Remotion, vizpex.media.export_preset, or ask the user for the master).',
            '5. Verify: vizpex.presets.audit_netflix {sequence_id, input_path: output_path}. Report loudness_compliance, decode status, fps/resolution and all artifact paths.',
            '6. If targets are missed, correct audio gain/loudnorm or caption timing and re-export; never claim compliance without the measured report.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'deliver-bbc',
    {
      title: 'BBC broadcast delivery',
      description: 'Prepare and verify a UK broadcast deliverable: −23 LUFS ±1 LU, −1 dBTP, 160–180 WPM boxed 2-line captions.',
      argsSchema: {
        input_path: z.string().optional().describe('Rendered master file to encode.'),
        sequence_id: z.string().optional().describe('Sequence to audit.'),
        output_path: z.string().optional().describe('Destination path for the deliverable.'),
      },
    },
    (args) => ({
      description: 'BBC broadcast delivery',
      messages: [
        userMessage(
          lines(
            'Prepare a BBC-style UK broadcast delivery package.',
            args.sequence_id ? `Sequence: ${args.sequence_id}.` : '',
            args.input_path ? `Rendered master: ${args.input_path}.` : '',
            args.output_path ? `Deliverable output: ${args.output_path}.` : '',
            'Targets: 1920x1080 at 25 fps (or 50 fps), H.264, audio −23 LUFS ±1 LU integrated, true peak ≤ −1 dBTP, caption reading speed 160–180 WPM, max 2 lines, boxed captions (bbc_box style), accurate to dialogue and shot changes.',
            'Steps:',
            '1. vizpex.get_state_snapshot; vizpex.audit_timeline {preset: "broadcast.bbc"}; fix errors.',
            '2. Captions: vizpex.captions.apply_style_preset {preset: "bbc_box"}; vizpex.captions.fit_style_to_preset {preset: "broadcast.bbc"}; split overly long cues and adjust durations so WPM stays in 160–180; vizpex.captions.lint {preset: "broadcast.bbc"}.',
            '3. Encode with vizpex.presets.export_bbc {input_path, output_path, loudnorm: "two-pass"}.',
            '4. Verify with vizpex.presets.audit_bbc {sequence_id, input_path: output_path} and report the measured loudness/WPM results and artifact paths.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'dcmp-accessible-captions',
    {
      title: 'DCMP accessible captions',
      description: 'Make captions accessible: speaker IDs, non-speech descriptions, solid box style and DCMP lint.',
      argsSchema: {
        sequence_id: z.string().optional().describe('Sequence id (defaults to active).'),
      },
    },
    (args) => ({
      description: 'DCMP accessible captions',
      messages: [
        userMessage(
          lines(
            `Make the captions accessible for DCMP delivery${args.sequence_id ? ` on sequence ${args.sequence_id}` : ''}.`,
            'Steps:',
            '1. vizpex.get_state_snapshot and vizpex.captions.get_cues (paginate until truncated is false).',
            '2. Transcribe or read the dialogue. Identify every speaker and give each a consistent speaker ID prefix on its cues, e.g. "TEACHER: ...", "STUDENT 1: ...". Add [bracketed] descriptions for meaningful non-speech audio such as [door slams], [upbeat music], [laughter], [bell rings].',
            '3. Rewrite cues with vizpex.captions.replace_cues keeping sentence case and accurate word-for-word dialogue; preserve timing or sync to speech.',
            '4. Apply style: vizpex.captions.apply_style_preset {preset: "dcmp_accessible"} and vizpex.captions.fit_style_to_preset {preset: "access.dcmp"}.',
            '5. Lint: vizpex.captions.lint {preset: "access.dcmp"}. Fix every error (missing speaker IDs, missing descriptions for non-speech cues, CPS, duration, line limits).',
            '6. Export sidecars vizpex.captions.export_file {format: "srt"} and {format: "vtt"}; report lint results and sidecar paths.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'remotion-motion-graphics',
    {
      title: 'Remotion motion graphics',
      description: 'Design and render a motion-graphics composition with the local Remotion studio.',
      argsSchema: {
        concept: z.string().describe('What the motion graphic should show (hook card, kinetic captions, subject scene, camera move).'),
        composition: z.string().optional().describe('Preferred composition id: HookAndCTACard, KineticCaptions, LayeredSubjectScene, SpringCameraRigDemo.'),
      },
    },
    (args) => ({
      description: 'Remotion motion graphics',
      messages: [
        userMessage(
          lines(
            `Create a motion graphic: ${args.concept}.${args.composition ? ` Preferred composition: ${args.composition}.` : ''}`,
            'Steps:',
            '1. Read vizpex://remotion/compositions for the available components (SpringCameraRig, KineticCaptions, LayeredSubjectScene, HookAndCTACard) and their props.',
            '2. Pick the composition and build a props JSON that matches the brief and the delivery preset (width, height, fps, durationInFrames, palette, safeArea, text).',
            '3. Preview options: cd remotion-studio && npm run studio (interactive) or render a still: npx remotion still src/index.ts <CompositionId> out/preview.png --props=props.json.',
            '4. Render: node remotion-studio/scripts/render.mjs --composition <CompositionId> --props props.json --out <output.mp4> (or npx remotion render src/index.ts <CompositionId> <output.mp4> --props=props.json).',
            '5. Inspect a rendered frame or the output video (vizpex.media.extract_frame + view) and iterate on timing, legibility and safe-area placement.',
            '6. If the graphic belongs on the timeline, place the rendered MP4 with vizpex.media.import_and_place and continue with transitions/captions. Report props, render command and output paths.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'setup-asset-library',
    {
      title: 'Set up the asset library',
      description: 'Scaffold the 30 leaf asset folders, explore the 97-entry starter catalog, ingest real files into assets_manifest.json v2.0 and use SFX peak alignment.',
      argsSchema: {
        asset_root: z.string().optional().describe('Override the asset root folder (default from VIZPEX_ASSET_ROOT / ~/VizpexAssets).'),
      },
    },
    (args) => ({
      description: 'Asset library setup',
      messages: [
        userMessage(
          lines(
            `Set up and verify the Vizpex asset library${args.asset_root ? ` at ${args.asset_root}` : ''}.`,
            'Steps:',
            '1. vizpex.assets.layout to inspect which of the 30 canonical leaf folders exist. Read vizpex://assets/layout for the folder map and manifest v2.0 schema.',
            '2. vizpex.assets.scaffold_folders (optionally dry_run first) to create any missing folders — idempotent, never overwrites files.',
            '3. vizpex.assets.list_catalog / read vizpex://assets/catalog: the 97-entry starter catalog tells you what kinds of media belong in each folder (30–60 s B-roll, SFX with suggested peak offsets, music beds, overlays, LUTs, captions/graphics, textures, fonts, alpha VFX, editable templates). Ask the user to drop licensed files into the matching folders, or use the optional env-gated stock fetch (vizpex.assets.provider_status, vizpex.assets.fetch_stock) if a provider key is configured.',
            '4. vizpex.assets.ingest to scan folders, probe media, measure SFX peak offsets and write assets_manifest.json v2.0 + catalog_index.json. Then vizpex.assets.stats to confirm counts and SFX peak coverage.',
            '5. Demonstrate usage: vizpex.assets.search {query, kind}, then for SFX vizpex.assets.sfx_align {target_sec, query} and vizpex.assets.sfx_place_aligned {sfx_id, target_sec, expected_revision} to land a peak on a cut.',
            '6. Report folder completeness, manifest stats, missing catalog slots and the exact paths written.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'timeline-qa-and-fix',
    {
      title: 'Timeline QA and fix',
      description: 'Audit the timeline and fix gaps, overlaps, out-of-bounds clips, safe-area and caption issues.',
      argsSchema: {
        preset: z.string().optional().describe('Delivery preset id or alias (default reels).'),
        sequence_id: z.string().optional().describe('Sequence to audit (defaults to active).'),
      },
    },
    (args) => ({
      description: 'Timeline QA and fix',
      messages: [
        userMessage(
          lines(
            `Audit the timeline for preset ${args.preset ?? 'social.reels_tiktok_shorts'} and fix every issue.`,
            args.sequence_id ? `Sequence: ${args.sequence_id}.` : 'Use the active sequence.',
            'Steps:',
            '1. vizpex.verify_connection, vizpex.get_state_snapshot, then vizpex.audit_timeline {preset, sequence_id, check_media_exists: true}.',
            '2. Group issues by severity. Typical fixes: gaps between clips (extend/trim/move clips), overlaps (trim or move), clips with end beyond duration, locked tracks (vizpex.track.set_locked false), out-of-bounds transforms inside the preset safe area (vizpex.clip.set_position_x/y, set_scale), caption lint errors (vizpex.captions.*), missing media (vizpex.admin.relink_media if admin profile is enabled, otherwise report the missing paths).',
            '3. Re-read the revision after every edit batch (responses include revision) and re-run vizpex.audit_timeline until errors are zero or only user decisions remain.',
            '4. Report a before/after issue table, tools used and any unresolved items.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'recover-uncertain-operation',
    {
      title: 'Recover from an uncertain host operation',
      description: 'Safely resolve HOST_RECOVERY_REQUIRED: inspect state, decide what happened, acknowledge the single-use token and resume.',
      argsSchema: {
        operation_id: z.string().optional().describe('Operation id from the recovery record, when known.'),
      },
    },
    (args) => ({
      description: 'Recovery workflow',
      messages: [
        userMessage(
          lines(
            `A host operation returned HOST_RECOVERY_REQUIRED${args.operation_id ? ` (operation_id ${args.operation_id})` : ''}. Resolve it safely.`,
            'Steps:',
            '1. Do NOT retry the failed tool yet. Project mutations are blocked while a recovery record is pending.',
            '2. Call vizpex.recovery.status and read vizpex://project/state. Note each pending record: tool, reason, expected_revision, last_known_revision, created_at and token_hint.',
            '3. Call vizpex.get_state_snapshot and inspect the project graph (vizpex://project/graph). Compare the current revision and the affected sequence/clip/track with what existed before the uncertain call to decide whether the edit applied.',
            '4. If the edit did not apply, acknowledge the record with vizpex.recovery.acknowledge {token, note} (use the token returned by the original HOST_RECOVERY_REQUIRED error; tokens are single-use and never shown again in full) and re-apply the edit with the fresh expected_revision.',
            '5. If the edit did apply (or partially applied), acknowledge, then repair the state with explicit edits (trim/remove/replace) instead of replaying.',
            '6. If the token was lost, an operator with the admin profile can inspect records and use vizpex.admin.acknowledge_all_recoveries {confirm: "ACKNOWLEDGE ALL"} only after manual host inspection.',
            '7. Re-run vizpex.audit_timeline and report what happened, the acknowledgement note and the verified revision.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );

  server.registerPrompt(
    'new-project-from-scratch',
    {
      title: 'New project from scratch',
      description: 'Create a sequence for a delivery preset, add media, captions, audio and export the first cut.',
      argsSchema: {
        name: z.string().describe('Project or sequence name.'),
        preset: z.string().optional().describe('Delivery preset id or alias (default reels).'),
        fps: z.string().optional().describe('Frame rate (defaults to the preset default).'),
      },
    },
    (args) => ({
      description: 'New project from scratch',
      messages: [
        userMessage(
          lines(
            `Create a new project/sequence named "${args.name}" for preset ${args.preset ?? 'social.reels_tiktok_shorts'}${args.fps ? ` at ${args.fps} fps` : ''}.`,
            'Steps:',
            '1. vizpex.verify_connection and vizpex.get_state_snapshot; note the revision.',
            '2. Read vizpex://presets (or vizpex.presets.safe_area {preset}) for frame size, fps, safe area, audio target and caption rules.',
            '3. Create the sequence: vizpex.sequence.create {name, width, height, fps, preset?} with expected_revision; activate it if needed (vizpex.sequence.activate).',
            '4. Add tracks as needed (vizpex.track.add with kind video/audio/graphics/adjustment) and keep at least V1 + A1.',
            '5. Place media: ask for footage or search the asset library (vizpex.assets.search); probe files (vizpex.media.probe) and place them (vizpex.media.import_and_place / vizpex.clip.add). Build the hook → body → CTA structure.',
            '6. Add transitions, captions (vizpex.captions.transcribe or import_text, apply_style_preset, fit_style_to_preset), and audio finishing (music, SFX aligned, loudness).',
            '7. Audit (vizpex.audit_timeline {preset}), render/export (vizpex.presets.export) and verify (vizpex.presets.audit with input_path). Report the sequence id, revision history, output path and audit summary.',
            PROTOCOL,
          ),
        ),
      ],
    }),
  );
}
