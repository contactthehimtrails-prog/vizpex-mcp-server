import { parseSubtitles } from '../../media/captions.js';
import { checkLoudness, lintCaptions } from '../../presets/compliance.js';
import { getPreset, listPresets, PRESET_IDS, safeRectForPreset, safeRectPixels, type DeliveryPreset } from '../../presets/presets.js';
import { auditProjectGraph } from '../../safety/audit.js';
import { PRESET_TOOL_SLUGS } from '../matrices.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolContext, ToolDefinition } from '../types.js';
import { VizpexError } from '../../util/result.js';

const INPUT = s.str('Local path of the rendered master file.', { minLength: 1 });
const OUTPUT = s.str('Local destination path for the encoded deliverable.', { minLength: 1 });
const SEQUENCE_ID = s.str('Sequence id (defaults to the active sequence).');
const CRF = s.int('x264 CRF quality (lower = better; default 18).', { min: 0, max: 51, default: 18 });
const LOUDNORM = s.enum('Loudness normalization mode.', ['two-pass', 'single-pass', 'off'], { default: 'two-pass' });

function presetOrThrow(id: string): DeliveryPreset {
  try {
    return getPreset(id);
  } catch (error) {
    throw new VizpexError('UNKNOWN_PRESET', error instanceof Error ? error.message : `Unknown delivery preset "${id}".`, { details: { preset: id, valid: [...PRESET_IDS] } });
  }
}

async function captionCuesForLint(ctx: ToolContext, sequenceId: string | undefined, content: string | undefined): Promise<{ cues: Array<{ start_sec: number; end_sec: number; text: string; speaker?: string }>; source: 'content' | 'timeline' | 'none'; sequenceId: string | null }> {
  if (content !== undefined) {
    const parsed = parseSubtitles(content);
    return { cues: parsed.cues, source: 'content', sequenceId: null };
  }
  const graph = await ctx.adapter.getProjectGraph();
  const seqId = sequenceId ?? graph.active_sequence_id;
  const seq = graph.sequences.find((sq) => sq.id === seqId);
  if (sequenceId && !seq) throw new VizpexError('NOT_FOUND', `Sequence "${sequenceId}" was not found.`);
  const track = graph.caption_tracks.find((t) => t.sequence_id === seqId) ?? null;
  const cues = track ? track.cues.map((c) => ({ start_sec: c.start_sec, end_sec: c.end_sec, text: c.text, ...(c.speaker ? { speaker: c.speaker } : {}) })) : [];
  return { cues, source: cues.length > 0 ? 'timeline' : 'none', sequenceId: seqId };
}

function buildPresetMatrixTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const entry of PRESET_TOOL_SLUGS) {
    const preset = getPreset(entry.presetId);
    const slug = entry.slug;
    tools.push(
      tool(`vizpex.presets.export_${slug}`, {
        title: `Export for ${entry.label}`,
        summary: `Encode a master for the ${preset.label} preset (${preset.width}x${preset.height} @ ${preset.default_fps} fps, ${preset.aspect_ratio}, audio ${preset.audio.integrated_lufs} LUFS / ${preset.audio.true_peak_db} dBTP), verify the file and report loudness compliance.`,
        side_effect: 'filesystem',
        category: 'presets.export',
        tags: ['presets', 'export', 'render', 'delivery', slug, preset.id, 'compliance'],
        estimated_seconds: 50,
        input_schema: obj(
          {
            input_path: INPUT,
            output_path: OUTPUT,
            crf: CRF,
            burn_subtitles_path: s.str('Optional SRT/ASS sidecar to hard-code into the picture.'),
            loudnorm: LOUDNORM,
          },
          ['input_path', 'output_path'],
        ),
        handler: async (args, ctx) => {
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
          };
        },
      }),
      tool(`vizpex.presets.check_captions_${slug}`, {
        title: `Check captions for ${entry.label}`,
        summary: `Lint timeline captions (or supplied SRT/VTT content) against the ${preset.label} caption rules: ${preset.captions.notes}`,
        profile: 'readonly',
        side_effect: 'none',
        category: 'presets.compliance',
        tags: ['presets', 'captions', 'lint', 'compliance', slug, preset.id, 'cps', 'wpm'],
        input_schema: obj({
          sequence_id: SEQUENCE_ID,
          content: s.str('Optional SRT/VTT text to lint instead of the timeline captions.', { maxLength: 500_000 }),
          max_cps_override: s.num('Override the preset CPS limit (e.g. 17 for Netflix kids).', { min: 1, max: 60 }),
          shot_changes_sec: s.arr('Cut times in seconds where captions should not straddle a shot change.', s.num('Cut time in seconds.', { min: 0 })),
        }),
        handler: async (args, ctx) => {
          const graph = await ctx.adapter.getProjectGraph();
          const source = await captionCuesForLint(ctx, args.sequence_id, args.content);
          const report = lintCaptions(source.cues, {
            preset,
            style: graph.caption_style,
            ...(args.max_cps_override !== undefined ? { maxCpsOverride: args.max_cps_override } : {}),
            ...(Array.isArray(args.shot_changes_sec) ? { shotChangesSec: args.shot_changes_sec as number[] } : {}),
          });
          return {
            ok: true,
            revision: graph.revision,
            preset_id: preset.id,
            preset_label: preset.label,
            caption_source: source.source,
            sequence_id: source.sequenceId,
            compliant: report.compliant,
            report,
          };
        },
      }),
      tool(`vizpex.presets.audit_${slug}`, {
        title: `Delivery audit for ${entry.label}`,
        summary: `Preflight a sequence for ${preset.label}: structural timeline audit, safe-area checks, caption compliance and optional rendered-file decode + loudness verification.`,
        profile: 'readonly',
        side_effect: 'none',
        category: 'presets.compliance',
        tags: ['presets', 'audit', 'preflight', 'compliance', 'delivery', slug, preset.id],
        input_schema: obj({
          sequence_id: SEQUENCE_ID,
          input_path: s.str('Optional rendered file to verify for loudness and decode integrity.'),
          check_media_exists: s.bool('Check that local media paths exist on disk.', { default: true }),
          max_cps_override: s.num('Override the preset CPS limit.', { min: 1, max: 60 }),
        }),
        handler: async (args, ctx) => {
          const graph = await ctx.adapter.getProjectGraph();
          const audit = await auditProjectGraph(graph, {
            preset: preset.id,
            checkMediaExists: args.check_media_exists !== false,
            ...(args.sequence_id ? { sequenceId: args.sequence_id } : {}),
          });
          if (args.max_cps_override !== undefined && audit.caption_lint) {
            // Re-lint the sequence captions with the caller's CPS override for this report only.
            const seqId = args.sequence_id ?? graph.active_sequence_id;
            const track = graph.caption_tracks.find((t) => t.sequence_id === seqId);
            if (track) {
              const overrideReport = lintCaptions(track.cues, { preset, style: graph.caption_style, maxCpsOverride: args.max_cps_override });
              audit.caption_lint = overrideReport;
              audit.errors = audit.issues.filter((i) => i.severity === 'error').length + overrideReport.error_count;
              audit.warnings = audit.issues.filter((i) => i.severity === 'warning').length + overrideReport.warning_count;
              audit.ok = audit.errors === 0;
            }
          }
          let fileCheck: Record<string, unknown> | null = null;
          let fileOk = true;
          if (args.input_path) {
            const verified = await ctx.ffmpeg.verifyFile(args.input_path, { loudnessTargetLufs: preset.audio.integrated_lufs, loudnessTargetTp: preset.audio.true_peak_db });
            const loudness = verified.loudness;
            const compliance = loudness && Number.isFinite(loudness.input_i) && Number.isFinite(loudness.input_tp) ? checkLoudness(loudness.input_i, loudness.input_tp, preset.id) : null;
            fileOk = verified.decodable && (compliance ? compliance.ok : true);
            fileCheck = {
              input_path: args.input_path,
              decodable: verified.decodable,
              decode_errors: verified.decode_errors,
              duration_sec: verified.probe.duration_sec,
              width: verified.probe.video?.width ?? null,
              height: verified.probe.video?.height ?? null,
              fps: verified.probe.video?.fps ?? null,
              expected: { width: preset.width, height: preset.height, fps: preset.default_fps, loudness: preset.audio.integrated_lufs, true_peak: preset.audio.true_peak_db },
              loudness_compliance: compliance,
            };
          }
          return {
            ok: audit.ok && fileOk,
            preset_id: preset.id,
            preset_label: preset.label,
            revision: graph.revision,
            delivery_ready: audit.ok && fileOk,
            audit,
            file_check: fileCheck,
          };
        },
      }),
    );
  }
  return tools;
}

const presetGeneralTools: ToolDefinition[] = [
  tool('vizpex.presets.recommend', {
    title: 'Recommend a delivery preset',
    summary: 'Pick the best delivery preset from your intent: vertical social, landscape social, square feed, streaming broadcast, UK broadcast or accessible/educational delivery.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'presets.guide',
    tags: ['presets', 'recommend', 'choose', 'delivery', 'guide'],
    input_schema: obj({
      aspect: s.enum('Target aspect ratio intent.', ['vertical_9_16', 'landscape_16_9', 'square_1_1'], { default: 'vertical_9_16' }),
      platform: s.enum('Primary destination.', ['reels', 'tiktok', 'shorts', 'youtube', 'instagram_feed', 'streaming', 'uk_broadcast', 'education', 'accessibility'], { default: 'reels' }),
      needs_captions: s.bool('Whether on-screen captions are required.', { default: true }),
    }),
    handler: async (args) => {
      const rules: Record<string, string> = {
        reels: 'social.reels_tiktok_shorts',
        tiktok: 'social.reels_tiktok_shorts',
        shorts: 'social.reels_tiktok_shorts',
        youtube: 'social.youtube_landscape',
        instagram_feed: 'social.square_feed',
        streaming: 'broadcast.netflix',
        uk_broadcast: 'broadcast.bbc',
        education: 'access.dcmp',
        accessibility: 'access.dcmp',
      };
      const preset = getPreset(rules[String(args.platform)] ?? 'social.reels_tiktok_shorts');
      const reasons: string[] = [];
      if (preset.id === 'social.reels_tiktok_shorts') reasons.push('9:16 vertical 1080x1920 at 30/60 fps with captions kept clear of the top 14%, bottom 22% and right 15% app UI zones.', 'Captions use 1–3 word kinetic pages at up to 35 CPS.');
      if (preset.id === 'social.youtube_landscape') reasons.push('16:9 1920x1080 at 24/30/60 fps with a 90% title-safe area and sidecar SRT/VTT captions.');
      if (preset.id === 'social.square_feed') reasons.push('1:1 1080x1080 feed framing with caption-safe margins for feed crops.');
      if (preset.id === 'broadcast.netflix') reasons.push('Streaming broadcast delivery at −27 LKFS integrated with a −2 dBTP ceiling, CPS and 2-line caption limits.');
      if (preset.id === 'broadcast.bbc') reasons.push('UK broadcast delivery at −23 LUFS with 160–180 WPM caption reading pace and 2-line boxed captions.');
      if (preset.id === 'access.dcmp') reasons.push('Accessible/educational delivery requiring speaker IDs and [bracketed] non-speech descriptions for DCMP.');
      if (args.aspect === 'landscape_16_9' && preset.aspect_ratio === '9:16') reasons.push('Note: you asked for landscape but the platform maps to a vertical preset; consider social.youtube_landscape for 16:9.');
      return {
        ok: true,
        recommended_preset_id: preset.id,
        preset,
        reasons,
        alternatives: listPresets().filter((p) => p.id !== preset.id).map((p) => p.id),
      };
    },
  }),

  tool('vizpex.presets.safe_area', {
    title: 'Inspect preset safe area and overlay geometry',
    summary: 'Return the normalized and pixel safe rectangle plus the excluded UI zones (top/bottom/left/right) for a delivery preset, ready for overlays and Remotion layouts.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'presets.guide',
    tags: ['presets', 'safe area', 'overlay', 'layout', 'captions', 'geometry', 'read'],
    input_schema: obj({ preset: s.str('Delivery preset id or alias.') }, ['preset']),
    handler: async (args) => {
      const preset = presetOrThrow(args.preset);
      const rect = safeRectForPreset(preset);
      const px = safeRectPixels(preset);
      return {
        ok: true,
        preset_id: preset.id,
        label: preset.label,
        width: preset.width,
        height: preset.height,
        safe_area_spec: preset.safe_area,
        safe_rect_normalized: rect,
        safe_rect_pixels: px,
        excluded_zones: {
          top: { pct: preset.safe_area.top_pct, pixels: px.top },
          bottom: { pct: preset.safe_area.bottom_pct, pixels: px.bottom },
          left: { pct: preset.safe_area.left_pct, pixels: px.left },
          right: { pct: preset.safe_area.right_pct, pixels: px.right },
        },
        caption_rules: preset.captions,
      };
    },
  }),

  tool('vizpex.presets.export', {
    title: 'Export with any delivery preset',
    summary: 'Encode a master for any preset id/alias, verify the result and report loudness compliance in one call.',
    side_effect: 'filesystem',
    category: 'presets.export',
    tags: ['presets', 'export', 'render', 'delivery', 'compliance'],
    estimated_seconds: 50,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        preset: s.str('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        crf: CRF,
        burn_subtitles_path: s.str('Optional SRT/ASS sidecar to hard-code into the picture.'),
        loudnorm: LOUDNORM,
      },
      ['input_path', 'output_path', 'preset'],
    ),
    handler: async (args, ctx) => {
      const preset = presetOrThrow(args.preset);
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
        export: exported,
        verification: { decodable: verified.decodable, decode_errors: verified.decode_errors, duration_sec: verified.probe.duration_sec, size_bytes: verified.probe.size_bytes },
        loudness_compliance: compliance,
      };
    },
  }),

  tool('vizpex.presets.audit', {
    title: 'Audit a sequence for any delivery preset',
    summary: 'Run timeline QA, safe-area checks, caption compliance and optional file verification for any preset.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'presets.compliance',
    tags: ['presets', 'audit', 'preflight', 'compliance', 'delivery'],
    input_schema: obj(
      {
        preset: s.str('Delivery preset id or alias.'),
        sequence_id: SEQUENCE_ID,
        input_path: s.str('Optional rendered file to verify.'),
        check_media_exists: s.bool('Check that local media paths exist on disk.', { default: true }),
      },
      ['preset'],
    ),
    handler: async (args, ctx) => {
      const preset = presetOrThrow(args.preset);
      const graph = await ctx.adapter.getProjectGraph();
      const audit = await auditProjectGraph(graph, {
        preset: preset.id,
        checkMediaExists: args.check_media_exists !== false,
        ...(args.sequence_id ? { sequenceId: args.sequence_id } : {}),
      });
      let fileCheck: Record<string, unknown> | null = null;
      let fileOk = true;
      if (args.input_path) {
        const verified = await ctx.ffmpeg.verifyFile(args.input_path, { loudnessTargetLufs: preset.audio.integrated_lufs, loudnessTargetTp: preset.audio.true_peak_db });
        const loudness = verified.loudness;
        const compliance = loudness && Number.isFinite(loudness.input_i) && Number.isFinite(loudness.input_tp) ? checkLoudness(loudness.input_i, loudness.input_tp, preset.id) : null;
        fileOk = verified.decodable && (compliance ? compliance.ok : true);
        fileCheck = { input_path: args.input_path, decodable: verified.decodable, decode_errors: verified.decode_errors, duration_sec: verified.probe.duration_sec, loudness_compliance: compliance };
      }
      return { ok: audit.ok && fileOk, preset_id: preset.id, revision: graph.revision, audit, file_check: fileCheck };
    },
  }),
];

export function buildPresetTools(): ToolDefinition[] {
  return [...buildPresetMatrixTools(), ...presetGeneralTools];
}

/** Pre-built preset tools (18 per-preset tools + 4 general tools). */
export const presetToolList: ToolDefinition[] = [...buildPresetMatrixTools(), ...presetGeneralTools];
