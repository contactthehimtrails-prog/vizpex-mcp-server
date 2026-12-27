import { checkLoudness } from '../../presets/compliance.js';
import { getPreset } from '../../presets/presets.js';
import { describeNextStep, REFCLONE_DIFF_TIMESTAMPS, REFCLONE_REQUIRED_PASSES, REFCLONE_WORKFLOW_ID, REFCLONE_WORKFLOW_VERSION } from '../../workflows/refclone.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolDefinition } from '../types.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const SESSION_ID = s.str('Reference-clone session id (from vizpex.workflows.refclone.start or .list).', { minLength: 1 });

const workflowTools: ToolDefinition[] = [
  tool('vizpex.workflows.refclone.start', {
    title: 'Reference clone: start session',
    summary: 'Start a reference-clone-master v2 session for a reference video: deep analysis → hybrid Remotion/editor routing → 3 side-by-side visual diff passes.',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'start', 'remotion', 'analysis', 'v2'],
    input_schema: obj(
      {
        reference_path: s.str('Local path to the reference video to study.', { minLength: 1 }),
        goal: s.str('What the output should achieve (style, pacing, message).'),
        name: s.str('Optional session name.'),
        preset: s.str('Target delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        output_video_path: s.str('Optional path where the rendered output cut will be written.'),
      },
      ['reference_path'],
    ),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.create({
        reference_path: args.reference_path,
        ...(args.goal ? { goal: args.goal } : {}),
        ...(args.name ? { name: args.name } : {}),
        ...(args.preset ? { preset: args.preset } : {}),
        ...(args.output_video_path ? { output_video_path: args.output_video_path } : {}),
      });
      const status = await ctx.refclone.status(session.id);
      return {
        ok: true,
        workflow_id: REFCLONE_WORKFLOW_ID,
        workflow_version: REFCLONE_WORKFLOW_VERSION,
        session_id: session.id,
        session,
        next: status.next,
        phases: [
          'Phase A — deep reference analysis (shots, cuts, palette, loudness, optional transcript)',
          `Phase B — hybrid routing plan (Remotion compositions + editor patches) and apply`,
          `Phase C — ${REFCLONE_REQUIRED_PASSES} side-by-side visual diff passes (LEFT reference, RIGHT output, ${REFCLONE_DIFF_TIMESTAMPS} timestamps each)`,
        ],
      };
    },
  }),

  tool('vizpex.workflows.refclone.analyze', {
    title: 'Reference clone: Phase A deep analysis',
    summary: 'Phase A: analyze the reference video for duration, shot boundaries, cut list, frame palette, loudness and (opt-in) a transcript. Cheap by default; no paid APIs.',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'phase a', 'analyze', 'shots', 'palette', 'loudness', 'transcript'],
    estimated_seconds: 30,
    input_schema: obj(
      {
        session_id: SESSION_ID,
        deep: s.bool('Run scripts/deep_ref_analyze.py for cut scoring, palette and loudness (default true).', { default: true }),
        transcribe: s.bool('Also transcribe the reference audio with local faster-whisper (slower, opt-in).', { default: false }),
        model: s.str('faster-whisper model when transcribe=true (tiny, base, small, medium, large-v3).'),
        scene_threshold: s.num('Scene change threshold 0.01–0.99 (default 0.3; lower detects more cuts).', { min: 0.01, max: 0.99 }),
        palette_samples: s.int('Number of palette swatches to extract.', { min: 2, max: 12, default: 6 }),
      },
      ['session_id'],
    ),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.analyze(args.session_id, {
        ...(args.deep !== undefined ? { deep: args.deep } : {}),
        ...(args.transcribe !== undefined ? { transcribe: args.transcribe } : {}),
        ...(args.model ? { model: args.model } : {}),
        ...(args.scene_threshold !== undefined ? { sceneThreshold: args.scene_threshold } : {}),
        ...(args.palette_samples !== undefined ? { paletteSamples: args.palette_samples } : {}),
      });
      const status = await ctx.refclone.status(session.id);
      return {
        ok: true,
        session_id: session.id,
        status: session.status,
        phase_a: session.phase_a,
        summary: status.summary,
        next: status.next,
      };
    },
  }),

  tool('vizpex.workflows.refclone.set_output', {
    title: 'Reference clone: set output video path',
    summary: 'Register the rendered output cut path for a session before requesting visual diff passes.',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'output', 'render'],
    input_schema: obj({ session_id: SESSION_ID, output_video_path: s.str('Local path of the rendered output video.', { minLength: 1 }) }, ['session_id', 'output_video_path']),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.setOutput(args.session_id, args.output_video_path);
      const status = await ctx.refclone.status(session.id);
      return { ok: true, session_id: session.id, output_video_path: session.output_video_path ?? args.output_video_path, next: status.next };
    },
  }),

  tool('vizpex.workflows.refclone.plan', {
    title: 'Reference clone: Phase B hybrid routing plan',
    summary: 'Phase B: build the hybrid routing plan that decides which beats are best produced as Remotion compositions (HookAndCTACard, KineticCaptions, LayeredSubjectScene) and which become editor patches (cuts, transforms, transitions, audio).',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'phase b', 'plan', 'routing', 'remotion', 'hybrid'],
    input_schema: obj({ session_id: SESSION_ID }, ['session_id']),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.plan(args.session_id);
      const status = await ctx.refclone.status(session.id);
      return {
        ok: true,
        session_id: session.id,
        status: session.status,
        phase_b: session.phase_b,
        next: status.next,
      };
    },
  }),

  tool('vizpex.workflows.refclone.apply_plan', {
    title: 'Reference clone: apply Phase B editor plan',
    summary: 'After explicit review, assemble the reference video itself on an editor timeline. Suggested transitions are optional; Remotion assets are returned as a render queue, not automatically rendered or applied.',
    side_effect: 'project',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'phase b', 'apply', 'patches', 'timeline', 'remotion'],
    input_schema: obj(
      {
        session_id: SESSION_ID,
        sequence_id: s.str('Optional existing EMPTY sequence to build into (defaults to creating a new sequence for the session).'),
        name: s.str('Name for the created output sequence.'),
        confirm_reference_assembly: s.bool('Explicitly confirm that you reviewed the plan and want the reference video itself placed on the timeline. This does not select replacement assets or apply Remotion renders.'),
        include_suggested_transitions: s.bool('Opt in to heuristic transition suggestions from the reviewed plan. Default false.', { default: false }),
        expected_revision: EXPECTED_REVISION,
      },
      ['session_id', 'expected_revision', 'confirm_reference_assembly'],
    ),
    handler: async (args, ctx) => {
      const expectedRevision = ctx.expectedRevision;
      if (expectedRevision === undefined) throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'expected_revision is required.');
      const result = await ctx.refclone.applyPlan(args.session_id, {
        adapter: ctx.adapter,
        expectedRevision,
        idempotencyKey: ctx.idempotencyKey,
        source: ctx.toolName,
        confirmReferenceAssembly: args.confirm_reference_assembly === true,
        includeSuggestedTransitions: args.include_suggested_transitions === true,
        ...(args.sequence_id ? { sequenceId: args.sequence_id } : {}),
        ...(args.name ? { name: args.name } : {}),
      });
      const status = await ctx.refclone.status(result.session.id);
      return {
        ok: true,
        session_id: result.session.id,
        sequence_id: result.sequence_id,
        revision: result.applied.revision,
        applied: result.applied.applied,
        operations: result.applied.operations,
        patch_count: result.patches.length,
        patches: result.patches,
        remotion_render_queue: result.remotion_render_queue,
        phase_b: result.session.phase_b,
        next: status.next,
      };
    },
  }),

  tool('vizpex.workflows.refclone.diff_pass', {
    title: 'Reference clone: Phase C visual diff pass',
    summary: 'Record one Phase C pass: render the output cut, build visual_diff.jpg (LEFT reference, RIGHT output at 6 timestamps) with SSIM/colour metrics, and review it before the next pass. Three passes are mandatory.',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'phase c', 'diff', 'visual diff', 'review', 'ssim', 'comparison'],
    estimated_seconds: 25,
    input_schema: obj(
      {
        session_id: SESSION_ID,
        output_video: s.str('Path to the rendered output cut (defaults to the session output video path from apply_plan or set_output).'),
        timestamps_sec: s.arr('Exactly 6 timestamps in seconds for the comparison sheet (defaults to evenly spaced reference times).', s.num('Time in seconds.', { min: 0 }), { minItems: 6, maxItems: 6 }),
        notes: s.str('Reviewer notes describing the differences found in this pass.'),
      },
      ['session_id'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.refclone.diffPass(args.session_id, {
        ...(args.output_video ? { outputVideo: args.output_video } : {}),
        ...(Array.isArray(args.timestamps_sec) ? { timestampsSec: args.timestamps_sec as number[] } : {}),
        ...(args.notes ? { notes: args.notes } : {}),
      });
      return { ok: true, session_id: result.session.id, ...result };
    },
  }),

  tool('vizpex.workflows.refclone.status', {
    title: 'Reference clone: session status and next step',
    summary: 'Return a session with its phase progress, diff-pass results, latest visual_diff.jpg path and the exact next tool to call.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'status', 'next step', 'read'],
    input_schema: obj({ session_id: SESSION_ID }, ['session_id']),
    handler: async (args, ctx) => {
      const status = await ctx.refclone.status(args.session_id);
      return { ok: true, session_id: status.session.id, ...status };
    },
  }),

  tool('vizpex.workflows.refclone.get', {
    title: 'Reference clone: get session',
    summary: 'Return the full stored reference-clone session document (Phase A analysis, Phase B plan, Phase C passes, events).',
    profile: 'readonly',
    side_effect: 'none',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'get', 'session', 'read'],
    input_schema: obj({ session_id: SESSION_ID }, ['session_id']),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.get(args.session_id);
      return { ok: true, session, next: describeNextStep(session) };
    },
  }),

  tool('vizpex.workflows.refclone.list', {
    title: 'Reference clone: list sessions',
    summary: 'List every stored reference-clone session with status, progress, pass count and latest diff sheet.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'list', 'sessions', 'read'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const sessions = await ctx.refclone.list();
      return { ok: true, count: sessions.length, sessions };
    },
  }),

  tool('vizpex.workflows.refclone.abort', {
    title: 'Reference clone: abort session',
    summary: 'Mark a reference-clone session as aborted so it no longer appears as active work (stored evidence is kept).',
    side_effect: 'filesystem',
    category: 'workflows.refclone',
    tags: ['workflow', 'reference clone', 'refclone', 'abort', 'cancel'],
    input_schema: obj({ session_id: SESSION_ID }, ['session_id']),
    handler: async (args, ctx) => {
      const session = await ctx.refclone.abort(args.session_id);
      return { ok: true, session_id: session.id, status: session.status, next: describeNextStep(session) };
    },
  }),

  tool('vizpex.workflows.export_for_preset', {
    title: 'Export a rendered cut for a delivery preset',
    summary: 'Workflow export helper: render a file for a preset (scale/crop, fps, H.264, optional subtitle burn-in, two-pass loudnorm), then verify the output and report loudness compliance against the preset targets.',
    side_effect: 'filesystem',
    category: 'workflows.export',
    tags: ['workflow', 'export', 'deliver', 'preset', 'render', 'loudness', 'verify'],
    estimated_seconds: 50,
    input_schema: obj(
      {
        input_path: s.str('Rendered master cut to encode.', { minLength: 1 }),
        output_path: s.str('Destination file path.', { minLength: 1 }),
        preset: s.str('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        crf: s.int('x264 CRF quality (lower = better).', { min: 0, max: 51, default: 18 }),
        burn_subtitles_path: s.str('Optional SRT/ASS sidecar to hard-code into the picture.'),
        loudnorm: s.enum('Loudness normalization mode.', ['two-pass', 'single-pass', 'off'], { default: 'two-pass' }),
      },
      ['input_path', 'output_path', 'preset'],
    ),
    handler: async (args, ctx) => {
      const preset = getPreset(args.preset);
      const exported = await ctx.ffmpeg.exportWithPreset(args.input_path, args.output_path, {
        presetId: preset.id,
        crf: args.crf ?? 18,
        ...(args.burn_subtitles_path ? { burnSubtitlesPath: args.burn_subtitles_path } : {}),
        loudnorm: (args.loudnorm ?? 'two-pass') as 'two-pass' | 'single-pass' | 'off',
      });
      const verified = await ctx.ffmpeg.verifyFile(args.output_path, { loudnessTargetLufs: preset.audio.integrated_lufs, loudnessTargetTp: preset.audio.true_peak_db });
      const measured = exported.loudness_measured ?? verified.loudness ?? undefined;
      const compliance = measured && Number.isFinite(measured.input_i) && Number.isFinite(measured.input_tp) ? checkLoudness(measured.input_i, measured.input_tp, preset.id) : null;
      return {
        ok: verified.decodable,
        preset_id: preset.id,
        preset_label: preset.label,
        export: exported,
        verification: { decodable: verified.decodable, decode_errors: verified.decode_errors, duration_sec: verified.probe.duration_sec, size_bytes: verified.probe.size_bytes },
        loudness_compliance: compliance,
        delivery_checklist: [
          `Container ${preset.video.container.toUpperCase()}, ${preset.width}x${preset.height} @ ${preset.default_fps} fps, ${preset.video.codec}`,
          `Audio ${preset.audio.integrated_lufs} LUFS ±${preset.audio.tolerance_lu} LU, true peak ≤ ${preset.audio.true_peak_db} dBTP`,
          `Caption sidecars: ${preset.caption_sidecar_formats.join(', ')} (burn-in ${preset.burn_in_captions ? 'expected' : 'optional'})`,
          `Safe area: top ${preset.safe_area.top_pct}%, bottom ${preset.safe_area.bottom_pct}%, left ${preset.safe_area.left_pct}%, right ${preset.safe_area.right_pct}%`,
        ],
      };
    },
  }),
];

export const workflowToolList = workflowTools;
