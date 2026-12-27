import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { CaptionCue, CaptionStyle, EditorPatch } from '../../adapter/types.js';
import { DEFAULT_CAPTION_STYLE } from '../../adapter/types.js';
import { lintCaptions } from '../../presets/compliance.js';
import { getPreset } from '../../presets/presets.js';
import { parseSubtitles, shiftCues, toAss, toSrt, toVtt } from '../../media/captions.js';
import { runProcess } from '../../media/process.js';
import { scriptPath } from '../../paths.js';
import { tool } from '../define.js';
import { obj, s, type JsonSchema } from '../json-schema.js';
import { CAPTION_STYLE_NUMERIC_PROPERTIES, type TrackStripPropertySpec } from '../matrices.js';
import type { ToolContext, ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse, sequenceById } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const SEQUENCE_ID = s.str('Sequence id (defaults to the active sequence).');
const CUE_SCHEMA = obj(
  {
    id: s.str('Optional stable cue id.'),
    start_sec: s.num('Cue start time in seconds.', { min: 0 }),
    end_sec: s.num('Cue end time in seconds (> start_sec).', { exclusiveMin: 0 }),
    text: s.str('Dialogue text. May contain speaker prefixes and [bracketed] non-speech descriptions.', { minLength: 1, maxLength: 2000 }),
    speaker: s.str('Optional speaker name (used for DCMP speaker identification).'),
  },
  ['start_sec', 'end_sec', 'text'],
);

async function readCues(ctx: ToolContext, sequenceId?: string): Promise<{ sequenceId: string; cues: CaptionCue[]; trackId: string | null; language: string; name: string | null; revision: number }> {
  const graph = await ctx.adapter.getProjectGraph();
  const seq = sequenceById(graph, sequenceId);
  const track = graph.caption_tracks.find((t) => t.sequence_id === seq.id) ?? null;
  return {
    sequenceId: seq.id,
    cues: track ? track.cues.map((c) => ({ ...c })) : [],
    trackId: track?.id ?? null,
    language: track?.language ?? 'en',
    name: track?.name ?? null,
    revision: graph.revision,
  };
}

function toPatchCues(cues: Array<{ id?: string; start_sec: number; end_sec: number; text: string; speaker?: string }>): Array<{ id?: string; start_sec: number; end_sec: number; text: string; speaker?: string }> {
  return cues.map((cue) => ({
    ...(cue.id ? { id: cue.id } : {}),
    start_sec: Number(cue.start_sec.toFixed(3)),
    end_sec: Number(cue.end_sec.toFixed(3)),
    text: cue.text.trim(),
    ...(cue.speaker ? { speaker: cue.speaker } : {}),
  }));
}

function styleChangesSchema(): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const [key, value] of Object.entries(DEFAULT_CAPTION_STYLE)) {
    if (typeof value === 'number') properties[key] = s.num(`Caption style ${key}.`);
    else if (typeof value === 'boolean') properties[key] = s.bool(`Caption style ${key}.`);
    else properties[key] = s.str(`Caption style ${key}.`);
  }
  return { type: 'object', description: 'Partial caption style patch (any subset of caption style keys).', properties, additionalProperties: false };
}

const STYLE_PRESETS: Record<string, { label: string; description: string; values: Partial<CaptionStyle> }> = {
  reels_kinetic: {
    label: 'Reels kinetic captions',
    description: 'Bold 1–3 word kinetic pages tuned for the Reels/TikTok/Shorts safe area (top 14% and bottom 22% clear, right 15% clear).',
    values: {
      font_family: 'Inter',
      font_size_px: 84,
      font_weight: 900,
      text_color: '#FFFFFF',
      active_word_color: '#FFE45C',
      highlight_color: '#FF3D81',
      stroke_color: '#08080A',
      stroke_width_px: 10,
      shadow_opacity: 0.5,
      background_color: '#0B0B0F',
      background_opacity: 0,
      position_y_pct: 60,
      max_width_pct: 72,
      line_height: 1.02,
      letter_spacing_px: 0,
      word_spacing_px: 0,
      words_per_page: 2,
      uppercase: true,
      corner_radius_px: 20,
      padding_x_px: 24,
      padding_y_px: 12,
      animation_duration_frames: 6,
      spring_damping: 12,
      spring_stiffness: 220,
    },
  },
  tiktok_pop: {
    label: 'TikTok pop captions',
    description: 'One-word-at-a-time high-energy pop captions with cyan/red highlight accents.',
    values: {
      font_family: 'Inter',
      font_size_px: 88,
      font_weight: 900,
      text_color: '#FFFFFF',
      active_word_color: '#25F4EE',
      highlight_color: '#FE2C55',
      stroke_color: '#08080A',
      stroke_width_px: 12,
      shadow_opacity: 0.4,
      background_opacity: 0,
      position_y_pct: 58,
      max_width_pct: 74,
      line_height: 1,
      words_per_page: 1,
      uppercase: true,
      corner_radius_px: 20,
      padding_x_px: 26,
      padding_y_px: 12,
      animation_duration_frames: 5,
      spring_damping: 10,
      spring_stiffness: 260,
    },
  },
  youtube_clean: {
    label: 'YouTube clean captions',
    description: 'Readable 4–5 word captions with a soft backdrop box, positioned above the player controls.',
    values: {
      font_family: 'Inter',
      font_size_px: 64,
      font_weight: 700,
      text_color: '#FFFFFF',
      active_word_color: '#FFE45C',
      highlight_color: '#FF3D81',
      stroke_color: '#08080A',
      stroke_width_px: 6,
      shadow_opacity: 0.4,
      background_color: '#0B0B0F',
      background_opacity: 0.55,
      position_y_pct: 88,
      max_width_pct: 80,
      line_height: 1.08,
      words_per_page: 5,
      uppercase: false,
      corner_radius_px: 14,
      padding_x_px: 20,
      padding_y_px: 10,
      animation_duration_frames: 8,
      spring_damping: 16,
      spring_stiffness: 160,
    },
  },
  netflix_box: {
    label: 'Netflix broadcast captions',
    description: 'Boxed, 2-line captions with high-contrast text for the Netflix delivery preset (≤ 20 CPS, 2 lines).',
    values: {
      font_family: 'Inter',
      font_size_px: 56,
      font_weight: 600,
      text_color: '#FFFFFF',
      active_word_color: '#FFFFFF',
      highlight_color: '#FFFFFF',
      stroke_color: '#000000',
      stroke_width_px: 0,
      shadow_opacity: 0,
      background_color: '#000000',
      background_opacity: 0.75,
      position_y_pct: 86,
      max_width_pct: 80,
      line_height: 1.1,
      letter_spacing_px: 0,
      word_spacing_px: 0,
      words_per_page: 6,
      uppercase: true,
      corner_radius_px: 0,
      padding_x_px: 16,
      padding_y_px: 8,
      animation_duration_frames: 1,
      spring_damping: 30,
      spring_stiffness: 200,
    },
  },
  bbc_box: {
    label: 'BBC broadcast captions',
    description: 'Boxed 2-line captions at 160–180 WPM reading pace for the BBC delivery preset (−23 LUFS).',
    values: {
      font_family: 'Inter',
      font_size_px: 52,
      font_weight: 700,
      text_color: '#FFFFFF',
      active_word_color: '#FFFFFF',
      highlight_color: '#FFFFFF',
      stroke_color: '#000000',
      stroke_width_px: 0,
      shadow_opacity: 0,
      background_color: '#000000',
      background_opacity: 0.85,
      position_y_pct: 86,
      max_width_pct: 78,
      line_height: 1.15,
      letter_spacing_px: 0,
      word_spacing_px: 0,
      words_per_page: 6,
      uppercase: false,
      corner_radius_px: 0,
      padding_x_px: 16,
      padding_y_px: 8,
      animation_duration_frames: 1,
      spring_damping: 30,
      spring_stiffness: 200,
    },
  },
  dcmp_accessible: {
    label: 'DCMP accessible captions',
    description: 'Solid black box, sentence case, speaker IDs and non-speech descriptions for accessible and educational delivery.',
    values: {
      font_family: 'Inter',
      font_size_px: 56,
      font_weight: 700,
      text_color: '#FFFFFF',
      active_word_color: '#FFFFFF',
      highlight_color: '#FFFFFF',
      stroke_color: '#000000',
      stroke_width_px: 0,
      shadow_opacity: 0,
      background_color: '#000000',
      background_opacity: 1,
      position_y_pct: 84,
      max_width_pct: 84,
      line_height: 1.2,
      letter_spacing_px: 0,
      word_spacing_px: 0,
      words_per_page: 6,
      uppercase: false,
      corner_radius_px: 0,
      padding_x_px: 18,
      padding_y_px: 10,
      animation_duration_frames: 1,
      spring_damping: 30,
      spring_stiffness: 200,
    },
  },
  podcast_minimal: {
    label: 'Podcast minimal captions',
    description: 'Clean sentence-case captions for talking-head and podcast clips with light backdrop.',
    values: {
      font_family: 'Inter',
      font_size_px: 58,
      font_weight: 700,
      text_color: '#FFFFFF',
      active_word_color: '#FFE45C',
      highlight_color: '#FF3D81',
      stroke_color: '#08080A',
      stroke_width_px: 4,
      shadow_opacity: 0.35,
      background_color: '#0B0B0F',
      background_opacity: 0.65,
      position_y_pct: 84,
      max_width_pct: 78,
      line_height: 1.15,
      words_per_page: 5,
      uppercase: false,
      corner_radius_px: 12,
      padding_x_px: 18,
      padding_y_px: 10,
      animation_duration_frames: 8,
      spring_damping: 18,
      spring_stiffness: 150,
    },
  },
};

const PRESET_STYLE_FIT: Record<string, Partial<CaptionStyle>> = {
  'social.reels_tiktok_shorts': { font_size_px: 80, weight: 800, position_y_pct: 62, max_width_pct: 72, words_per_page: 2, uppercase: true, line_height: 1.04 },
  'social.youtube_landscape': { font_size_px: 64, position_y_pct: 88, max_width_pct: 80, words_per_page: 5, uppercase: false, line_height: 1.08 },
  'social.square_feed': { font_size_px: 64, position_y_pct: 82, max_width_pct: 76, words_per_page: 4, uppercase: true, line_height: 1.08 },
  'broadcast.netflix': { font_size_px: 56, font_weight: 600, position_y_pct: 86, max_width_pct: 80, words_per_page: 6, uppercase: true, background_opacity: 0.75, stroke_width_px: 0, shadow_opacity: 0, corner_radius_px: 0, line_height: 1.1, animation_duration_frames: 1 },
  'broadcast.bbc': { font_size_px: 52, font_weight: 700, position_y_pct: 86, max_width_pct: 78, words_per_page: 6, uppercase: false, background_opacity: 0.85, stroke_width_px: 0, shadow_opacity: 0, corner_radius_px: 0, line_height: 1.15, animation_duration_frames: 1 },
  'access.dcmp': { font_size_px: 56, font_weight: 700, position_y_pct: 84, max_width_pct: 84, words_per_page: 6, uppercase: false, background_opacity: 1, stroke_width_px: 0, shadow_opacity: 0, corner_radius_px: 0, line_height: 1.2, animation_duration_frames: 1 },
};

/** Split words across at most `limit` lines as evenly as possible while respecting `chars`. */
function balanceLines(flat: string, limit: number, chars: number): string[] {
  const words = flat.split(' ').filter((w) => w.length > 0);
  const out: string[] = [];
  let index = 0;
  for (let line = 0; line < limit && index < words.length; line += 1) {
    const remainingLines = limit - line;
    const remainingWords = words.length - index;
    let take = Math.ceil(remainingWords / remainingLines);
    while (take > 1 && words.slice(index, index + take).join(' ').length > chars && take > Math.ceil(remainingWords / remainingLines)) take -= 1;
    out.push(words.slice(index, index + take).join(' '));
    index += take;
  }
  if (index < words.length && out.length > 0) out[out.length - 1] = `${out[out.length - 1]} ${words.slice(index).join(' ')}`;
  return out;
}

function numericStyleValue(style: CaptionStyle, spec: TrackStripPropertySpec): number {
  const raw = style[spec.key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.default;
}

function clampValue(value: number, spec: { min: number; max: number }): number {
  return Math.min(spec.max, Math.max(spec.min, value));
}

function buildStyleMatrixTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const spec of CAPTION_STYLE_NUMERIC_PROPERTIES) {
    const base = { category: 'captions.style', domain: 'captions', tags: ['captions', 'subtitle', 'style', spec.key] } as const;
    tools.push(
      tool(`vizpex.captions.set_${spec.key}`, {
        ...base,
        title: `Set caption ${spec.label.toLowerCase()}`,
        summary: `Set the caption style ${spec.key} (${spec.unit}, range ${spec.min}..${spec.max}; default ${spec.default}). ${spec.description}`,
        side_effect: 'project',
        input_schema: obj(
          { value: s.num(`${spec.label} in ${spec.unit}. ${spec.description}`, { min: spec.min, max: spec.max }), expected_revision: EXPECTED_REVISION },
          ['value', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: { [spec.key]: args.value } as Partial<CaptionStyle> }]);
          const style = applied.graph.caption_style;
          return appliedResponse(applied, { property: spec.key, value: style[spec.key] ?? null, unit: spec.unit, default: spec.default, style });
        },
      }),
      tool(`vizpex.captions.nudge_${spec.key}`, {
        ...base,
        title: `Nudge caption ${spec.label.toLowerCase()}`,
        summary: `Add delta to caption style ${spec.key} and clamp to ${spec.min}..${spec.max} ${spec.unit}. ${spec.description}`,
        side_effect: 'project',
        input_schema: obj(
          { delta: s.num(`Amount to add to ${spec.key} (${spec.unit}); negative values decrease it.`), expected_revision: EXPECTED_REVISION },
          ['delta', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          const graph = await ctx.adapter.getProjectGraph();
          const before = numericStyleValue(graph.caption_style, spec);
          const next = Number(clampValue(before + args.delta, spec).toFixed(6));
          const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: { [spec.key]: next } as Partial<CaptionStyle> }]);
          const style = applied.graph.caption_style;
          return appliedResponse(applied, {
            property: spec.key,
            previous: before,
            delta: args.delta,
            value: style[spec.key] ?? next,
            clamped: next !== Number((before + args.delta).toFixed(6)),
            unit: spec.unit,
            style,
          });
        },
      }),
      tool(`vizpex.captions.reset_${spec.key}`, {
        ...base,
        title: `Reset caption ${spec.label.toLowerCase()}`,
        summary: `Reset caption style ${spec.key} to its default (${spec.default} ${spec.unit}).`,
        side_effect: 'project',
        input_schema: obj({ expected_revision: EXPECTED_REVISION }, ['expected_revision']),
        handler: async (args, ctx) => {
          const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: { [spec.key]: spec.default } as Partial<CaptionStyle> }]);
          const style = applied.graph.caption_style;
          return appliedResponse(applied, { property: spec.key, reset: true, value: style[spec.key] ?? spec.default, default: spec.default, style });
        },
      }),
    );
  }
  return tools;
}

function renderCueFile(cues: CaptionCue[], format: 'srt' | 'vtt' | 'ass', graphStyle: CaptionStyle, width: number, height: number): string {
  if (format === 'srt') return toSrt(cues);
  if (format === 'vtt') return toVtt(cues);
  return toAss(cues, {
    width,
    height,
    fontFamily: graphStyle.font_family,
    fontSizePx: typeof graphStyle.font_size_px === 'number' ? graphStyle.font_size_px : undefined,
    textColor: graphStyle.text_color,
    outlineColor: graphStyle.stroke_color,
    outlineWidthPx: typeof graphStyle.stroke_width_px === 'number' ? graphStyle.stroke_width_px : undefined,
    uppercase: graphStyle.uppercase === true,
  });
}

function transcribeCuesFromStdout(stdout: string): { cues: Array<{ start_sec: number; end_sec: number; text: string; speaker?: string }>; language?: string; duration_sec?: number; model?: string } {
  const text = stdout.trim();
  if (text === '') throw new VizpexError('TRANSCRIBE_FAILED', 'The transcription script produced no output.');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.slice(text.lastIndexOf('\n{') >= 0 ? text.lastIndexOf('\n{') + 1 : 0)) as Record<string, unknown>;
  } catch {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch (error) {
      throw new VizpexError('TRANSCRIBE_FAILED', 'The transcription script did not return valid JSON.', { cause: error, details: { preview: text.slice(0, 400) } });
    }
  }
  if (parsed.ok === false) {
    throw new VizpexError(String(parsed.code ?? 'TRANSCRIBE_FAILED'), String(parsed.message ?? 'Transcription failed.'), { details: parsed.details as Record<string, unknown> | undefined });
  }
  const cues = Array.isArray(parsed.cues) ? (parsed.cues as Array<{ start_sec: number; end_sec: number; text: string; speaker?: string }>) : [];
  return {
    cues: cues.map((c) => ({ start_sec: Number(c.start_sec), end_sec: Number(c.end_sec), text: String(c.text), ...(c.speaker ? { speaker: String(c.speaker) } : {}) })),
    ...(typeof parsed.language === 'string' ? { language: parsed.language } : {}),
    ...(typeof parsed.duration_sec === 'number' ? { duration_sec: parsed.duration_sec } : {}),
    ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
  };
}

const extraTools: ToolDefinition[] = [
  tool('vizpex.captions.get_style', {
    title: 'Get caption style',
    summary: 'Return the project caption style (fonts, colours, stroke, shadow, box, position, kinetic animation) with defaults for reference.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'get', 'read', 'kinetic'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: graph.revision, style: graph.caption_style, defaults: DEFAULT_CAPTION_STYLE };
    },
  }),

  tool('vizpex.captions.set_style', {
    title: 'Update caption style (bulk)',
    summary: 'Patch any subset of caption style properties in one atomic edit (font, colours, stroke, shadow, box, position, metrics, animation).',
    side_effect: 'project',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'bulk', 'update', 'kinetic'],
    input_schema: obj({ changes: styleChangesSchema(), expected_revision: EXPECTED_REVISION }, ['changes', 'expected_revision']),
    handler: async (args, ctx) => {
      const changes = args.changes as Record<string, string | number | boolean>;
      const keys = Object.keys(changes);
      if (keys.length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide at least one caption style property in changes.');
      const unknown = keys.filter((key) => !(key in DEFAULT_CAPTION_STYLE));
      if (unknown.length > 0) throw new VizpexError('INVALID_ARGUMENTS', `Unknown caption style properties: ${unknown.join(', ')}.`);
      const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: changes as Partial<CaptionStyle> }]);
      return appliedResponse(applied, { updated_properties: keys, style: applied.graph.caption_style });
    },
  }),

  tool('vizpex.captions.apply_style_preset', {
    title: 'Apply caption style preset',
    summary: 'Apply a tuned caption style preset (reels_kinetic, tiktok_pop, youtube_clean, netflix_box, bbc_box, dcmp_accessible, podcast_minimal) in one patch.',
    side_effect: 'project',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'preset', 'reels', 'tiktok', 'youtube', 'netflix', 'bbc', 'dcmp', 'podcast'],
    input_schema: obj(
      { preset: s.enum('Caption style preset name.', Object.keys(STYLE_PRESETS)), expected_revision: EXPECTED_REVISION },
      ['preset', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const preset = STYLE_PRESETS[args.preset]!;
      const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: preset.values }]);
      return appliedResponse(applied, { preset: args.preset, label: preset.label, applied_values: preset.values, style: applied.graph.caption_style });
    },
  }),

  tool('vizpex.captions.list_style_presets', {
    title: 'List caption style presets',
    summary: 'List every built-in caption style preset with its description and style values.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'preset', 'list'],
    input_schema: obj({}),
    handler: async () => ({
      ok: true,
      count: Object.keys(STYLE_PRESETS).length,
      presets: Object.entries(STYLE_PRESETS).map(([id, preset]) => ({ id, label: preset.label, description: preset.description, values: preset.values })),
    }),
  }),

  tool('vizpex.captions.reset_all', {
    title: 'Reset caption style to defaults',
    summary: 'Reset every caption style property to the built-in default (white bold Inter, 8 px stroke, 3-word pages) in one patch.',
    side_effect: 'project',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'reset', 'defaults'],
    input_schema: obj({ expected_revision: EXPECTED_REVISION }, ['expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: { ...DEFAULT_CAPTION_STYLE } }]);
      return appliedResponse(applied, { reset: true, reset_properties: Object.keys(DEFAULT_CAPTION_STYLE), style: applied.graph.caption_style });
    },
  }),

  tool('vizpex.captions.fit_style_to_preset', {
    title: 'Fit caption style to delivery preset',
    summary: 'Tune caption size, position, box, line count and animation for a delivery preset (Reels/TikTok safe area, YouTube, square, Netflix box, BBC box, DCMP accessible).',
    side_effect: 'project',
    category: 'captions.style',
    domain: 'captions',
    tags: ['captions', 'style', 'preset', 'safe area', 'compliance', 'fit'],
    input_schema: obj({ preset: s.str('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'), expected_revision: EXPECTED_REVISION }, ['preset', 'expected_revision']),
    handler: async (args, ctx) => {
      const preset = getPreset(args.preset);
      const fit = PRESET_STYLE_FIT[preset.id] ?? {};
      const changes: Record<string, string | number | boolean> = {};
      for (const [key, value] of Object.entries(fit)) {
        const targetKey = key === 'weight' ? 'font_weight' : key;
        if (value !== undefined) changes[targetKey] = value as string | number | boolean;
      }
      const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: changes as Partial<CaptionStyle> }]);
      return appliedResponse(applied, {
        preset_id: preset.id,
        preset_label: preset.label,
        applied_changes: changes,
        style: applied.graph.caption_style,
        caption_rules: preset.captions,
        safe_area: preset.safe_area,
      });
    },
  }),

  tool('vizpex.captions.list', {
    title: 'List caption tracks',
    summary: 'List caption tracks for the project (or one sequence) with cue counts, language and time range.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'subtitle', 'list', 'tracks', 'read'],
    input_schema: obj({ sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = args.sequence_id ? sequenceById(graph, args.sequence_id) : null;
      const tracks = graph.caption_tracks
        .filter((t) => !seq || t.sequence_id === seq.id)
        .map((t) => ({
          id: t.id,
          sequence_id: t.sequence_id,
          name: t.name,
          language: t.language,
          cue_count: t.cues.length,
          first_cue_start_sec: t.cues[0]?.start_sec ?? null,
          last_cue_end_sec: t.cues[t.cues.length - 1]?.end_sec ?? null,
        }));
      return { ok: true, revision: graph.revision, sequence_id: seq?.id ?? null, count: tracks.length, tracks };
    },
  }),

  tool('vizpex.captions.get_cues', {
    title: 'Get caption cues',
    summary: 'Return every caption cue on a sequence with timing, text, speaker and optional pagination.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'cues', 'get', 'read', 'subtitle'],
    input_schema: obj({ sequence_id: SEQUENCE_ID, offset: s.int('Cue offset for pagination.', { min: 0, default: 0 }), limit: s.int('Maximum cues to return.', { min: 1, max: 2000, default: 500 }) }),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      const offset = args.offset ?? 0;
      const limit = args.limit ?? 500;
      const page = data.cues.slice(offset, offset + limit);
      return {
        ok: true,
        revision: data.revision,
        sequence_id: data.sequenceId,
        caption_track_id: data.trackId,
        language: data.language,
        total_cues: data.cues.length,
        offset,
        limit,
        truncated: offset + page.length < data.cues.length,
        cues: page,
      };
    },
  }),

  tool('vizpex.captions.replace_cues', {
    title: 'Replace caption cues',
    summary: 'Replace all caption cues on a sequence with the provided cue list (creates the caption track if missing).',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'cues', 'replace', 'subtitle', 'edit'],
    input_schema: obj(
      {
        sequence_id: SEQUENCE_ID,
        cues: s.arr('Caption cues in timeline order.', CUE_SCHEMA, { minItems: 0, maxItems: 5000 }),
        name: s.str('Caption track name.', { minLength: 1, maxLength: 80 }),
        language: s.str('BCP-47 language tag.', { minLength: 2, maxLength: 16 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['cues', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const cues = args.cues as Array<{ id?: string; start_sec: number; end_sec: number; text: string; speaker?: string }>;
      const applied = await applyAndReadback(ctx, [
        {
          op: 'caption.replace',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          cues: toPatchCues(cues),
          ...(args.name ? { name: args.name } : {}),
          ...(args.language ? { language: args.language } : {}),
        },
      ]);
      const seq = sequenceById(applied.graph, args.sequence_id);
      const track = applied.graph.caption_tracks.find((t) => t.sequence_id === seq.id) ?? null;
      return appliedResponse(applied, { sequence_id: seq.id, caption_track_id: track?.id ?? null, cue_count: track?.cues.length ?? 0, language: track?.language ?? 'en' });
    },
  }),

  tool('vizpex.captions.append_cues', {
    title: 'Append caption cues',
    summary: 'Append new cues to the existing caption track (existing cues are kept; cue times should not overlap).',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'cues', 'append', 'subtitle', 'edit'],
    input_schema: obj(
      {
        sequence_id: SEQUENCE_ID,
        cues: s.arr('Cues to append.', CUE_SCHEMA, { minItems: 1, maxItems: 5000 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['cues', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      const incoming = args.cues as Array<{ id?: string; start_sec: number; end_sec: number; text: string; speaker?: string }>;
      const merged = [...data.cues, ...incoming].sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
      const applied = await applyAndReadback(ctx, [{ op: 'caption.replace', sequence_id: data.sequenceId, cues: toPatchCues(merged), ...(data.name ? { name: data.name } : {}), language: data.language }]);
      const track = applied.graph.caption_tracks.find((t) => t.sequence_id === data.sequenceId) ?? null;
      return appliedResponse(applied, { sequence_id: data.sequenceId, added: incoming.length, cue_count: track?.cues.length ?? merged.length });
    },
  }),

  tool('vizpex.captions.import_text', {
    title: 'Import captions from SRT/VTT text',
    summary: 'Parse SRT or WebVTT content and replace the sequence captions, with optional language, track name and time shift.',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'import', 'srt', 'vtt', 'subtitle'],
    input_schema: obj(
      {
        content: s.str('SRT or WebVTT file content.', { minLength: 1, maxLength: 500_000 }),
        sequence_id: SEQUENCE_ID,
        name: s.str('Caption track name.', { minLength: 1, maxLength: 80 }),
        language: s.str('BCP-47 language tag (defaults to en or the track language).', { minLength: 2, maxLength: 16 }),
        shift_sec: s.num('Shift every cue by this many seconds (negative shifts earlier).', { default: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['content', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const parsed = parseSubtitles(args.content);
      const data = await readCues(ctx, args.sequence_id);
      let cues = parsed.cues;
      const shift = args.shift_sec ?? 0;
      if (shift !== 0) cues = shiftCues(cues, shift);
      if (cues.length === 0) throw new VizpexError('EMPTY_CAPTIONS', 'No caption cues were found in the provided content.');
      const applied = await applyAndReadback(ctx, [
        {
          op: 'caption.replace',
          sequence_id: data.sequenceId,
          cues: toPatchCues(cues),
          ...(args.name ? { name: args.name } : {}),
          language: args.language ?? data.language ?? 'en',
        },
      ]);
      const track = applied.graph.caption_tracks.find((t) => t.sequence_id === data.sequenceId) ?? null;
      return appliedResponse(applied, {
        sequence_id: data.sequenceId,
        format: parsed.format,
        cue_count: track?.cues.length ?? cues.length,
        warnings: parsed.warnings,
        shift_sec: shift,
        language: track?.language ?? 'en',
      });
    },
  }),

  tool('vizpex.captions.import_file', {
    title: 'Import captions from SRT/VTT file',
    summary: 'Read an SRT or WebVTT file from disk, validate it and replace the sequence captions. The file path is resolved on the local machine only.',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'import', 'srt', 'vtt', 'file', 'subtitle'],
    input_schema: obj(
      {
        path: s.str('Local path to an .srt or .vtt file.', { minLength: 1 }),
        sequence_id: SEQUENCE_ID,
        name: s.str('Caption track name.', { minLength: 1, maxLength: 80 }),
        language: s.str('BCP-47 language tag.', { minLength: 2, maxLength: 16 }),
        shift_sec: s.num('Shift every cue by this many seconds.', { default: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['path', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const ext = extname(String(args.path)).toLowerCase();
      if (!['.srt', '.vtt', '.ass'].includes(ext)) throw new VizpexError('INVALID_ARGUMENTS', `Unsupported caption file extension "${ext || '(none)'}". Use .srt or .vtt.`);
      let content: string;
      try {
        content = await readFile(args.path, 'utf8');
      } catch (error) {
        throw new VizpexError('FILE_READ_FAILED', `Could not read caption file "${args.path}": ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      const parsed = parseSubtitles(content);
      const data = await readCues(ctx, args.sequence_id);
      let cues = parsed.cues;
      const shift = args.shift_sec ?? 0;
      if (shift !== 0) cues = shiftCues(cues, shift);
      if (cues.length === 0) throw new VizpexError('EMPTY_CAPTIONS', `No caption cues were found in "${args.path}".`);
      const applied = await applyAndReadback(ctx, [
        {
          op: 'caption.replace',
          sequence_id: data.sequenceId,
          cues: toPatchCues(cues),
          ...(args.name ? { name: args.name } : {}),
          language: args.language ?? data.language ?? 'en',
        },
      ]);
      const track = applied.graph.caption_tracks.find((t) => t.sequence_id === data.sequenceId) ?? null;
      return appliedResponse(applied, {
        sequence_id: data.sequenceId,
        source_path: args.path,
        format: parsed.format,
        cue_count: track?.cues.length ?? cues.length,
        warnings: parsed.warnings,
        shift_sec: shift,
        language: track?.language ?? 'en',
      });
    },
  }),

  tool('vizpex.captions.shift', {
    title: 'Shift caption timing',
    summary: 'Shift every cue on the sequence by delta_sec (for example +0.25s to sync late dialogue). Cues are clamped at 0 and empty cues are dropped.',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'shift', 'sync', 'timing', 'retime'],
    input_schema: obj(
      {
        delta_sec: s.num('Seconds to add to every cue (negative shifts earlier).'),
        sequence_id: SEQUENCE_ID,
        drop_empty: s.bool('Drop cues that collapse to zero or negative duration.', { default: true }),
        expected_revision: EXPECTED_REVISION,
      },
      ['delta_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      if (data.cues.length === 0) throw new VizpexError('NO_CAPTIONS', 'This sequence has no caption cues to shift.');
      const shifted = shiftCues(data.cues, args.delta_sec, { minTimeSec: 0, dropEmpty: args.drop_empty !== false });
      const applied = await applyAndReadback(ctx, [{ op: 'caption.replace', sequence_id: data.sequenceId, cues: toPatchCues(shifted), ...(data.name ? { name: data.name } : {}), language: data.language }]);
      const track = applied.graph.caption_tracks.find((t) => t.sequence_id === data.sequenceId) ?? null;
      return appliedResponse(applied, {
        sequence_id: data.sequenceId,
        delta_sec: args.delta_sec,
        previous_cue_count: data.cues.length,
        cue_count: track?.cues.length ?? shifted.length,
        dropped_cues: data.cues.length - (track?.cues.length ?? shifted.length),
        first_cue_start_sec: track?.cues[0]?.start_sec ?? null,
      });
    },
  }),

  tool('vizpex.captions.clear', {
    title: 'Clear captions',
    summary: 'Remove every caption cue from the sequence (the caption style is kept).',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'clear', 'remove', 'reset'],
    input_schema: obj({ sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['expected_revision']),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      const applied = await applyAndReadback(ctx, [{ op: 'caption.replace', sequence_id: data.sequenceId, cues: [], ...(data.name ? { name: data.name } : {}), language: data.language }]);
      return appliedResponse(applied, { sequence_id: data.sequenceId, previous_cue_count: data.cues.length, cue_count: 0 });
    },
  }),

  tool('vizpex.captions.transform_text', {
    title: 'Transform caption text case',
    summary: 'Rewrite every cue text in UPPERCASE, lowercase, Title Case or Sentence case (for example to reset casing before a DCMP accessible pass).',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'text', 'case', 'uppercase', 'dcmp', 'edit'],
    input_schema: obj(
      { mode: s.enum('Case transform to apply.', ['upper', 'lower', 'title', 'sentence']), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION },
      ['mode', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      if (data.cues.length === 0) throw new VizpexError('NO_CAPTIONS', 'This sequence has no caption cues to transform.');
      const transform = (text: string): string => {
        if (args.mode === 'upper') return text.toUpperCase();
        if (args.mode === 'lower') return text.toLowerCase();
        if (args.mode === 'title') return text.replace(/\w\S*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
        const lower = text.toLowerCase();
        return lower.replace(/(^\s*[["'(]?\s*[a-z])|([.!?]\s+[a-z])/g, (match) => match.toUpperCase());
      };
      const cues = data.cues.map((cue) => {
        const speakerMatch = /^([A-Z][A-Z0-9 .&'()-]{0,31}:\s*)([\s\S]*)$/.exec(cue.text);
        if (speakerMatch && args.mode !== 'upper') return { ...cue, text: `${speakerMatch[1]}${transform(speakerMatch[2]!)}` };
        return { ...cue, text: transform(cue.text) };
      });
      const applied = await applyAndReadback(ctx, [{ op: 'caption.replace', sequence_id: data.sequenceId, cues: toPatchCues(cues), ...(data.name ? { name: data.name } : {}), language: data.language }]);
      return appliedResponse(applied, { sequence_id: data.sequenceId, mode: args.mode, cue_count: cues.length, sample: cues.slice(0, 3).map((c) => c.text) });
    },
  }),

  tool('vizpex.captions.rewrap_lines', {
    title: 'Rewrap caption cue lines',
    summary: 'Re-break each cue text into balanced lines with at most max_chars_per_line characters and max_lines lines (keeps readability rules for broadcast delivery).',
    side_effect: 'project',
    category: 'captions.cues',
    domain: 'captions',
    tags: ['captions', 'wrap', 'lines', 'format', 'broadcast'],
    input_schema: obj(
      {
        max_chars_per_line: s.int('Maximum characters per line.', { min: 12, max: 64, default: 42 }),
        max_lines: s.int('Maximum lines per cue.', { min: 1, max: 4, default: 2 }),
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['expected_revision'],
    ),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      if (data.cues.length === 0) throw new VizpexError('NO_CAPTIONS', 'This sequence has no caption cues to rewrap.');
      const maxChars = args.max_chars_per_line ?? 42;
      const maxLines = args.max_lines ?? 2;
      let truncated = 0;
      const cues = data.cues.map((cue) => {
        const flat = cue.text.replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
        const words = flat.split(' ');
        const lines: string[] = [];
        let current = '';
        for (const word of words) {
          const candidate = current === '' ? word : `${current} ${word}`;
          if (candidate.length <= maxChars || current === '') {
            current = candidate;
          } else {
            lines.push(current);
            current = word;
          }
        }
        if (current !== '') lines.push(current);
        if (lines.length > maxLines) {
          truncated += 1;
          return { ...cue, text: balanceLines(flat, maxLines, maxChars).join('\n') };
        }
        return { ...cue, text: lines.join('\n') };
      });
      const applied = await applyAndReadback(ctx, [{ op: 'caption.replace', sequence_id: data.sequenceId, cues: toPatchCues(cues), ...(data.name ? { name: data.name } : {}), language: data.language }]);
      return appliedResponse(applied, { sequence_id: data.sequenceId, max_chars_per_line: maxChars, max_lines: maxLines, cue_count: cues.length, rewrapped: true, overlong_cues: truncated, sample: cues.slice(0, 3).map((c) => c.text) });
    },
  }),

  tool('vizpex.captions.lint', {
    title: 'Lint captions against a preset',
    summary: 'Check reading speed (CPS), WPM, line/char limits, duration, gaps and (for DCMP) speaker IDs and non-speech descriptions. Returns errors and warnings.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.compliance',
    domain: 'captions',
    tags: ['captions', 'lint', 'compliance', 'cps', 'wpm', 'broadcast', 'dcmp', 'netflix', 'bbc'],
    input_schema: obj(
      {
        preset: s.str('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        sequence_id: SEQUENCE_ID,
        max_cps_override: s.num('Override the preset CPS limit (for example 17 for Netflix kids).', { min: 1, max: 60 }),
        shot_changes_sec: s.arr('Optional cut times in seconds where captions should not straddle a shot change.', s.num('Cut time in seconds.', { min: 0 })),
      },
      ['preset'],
    ),
    handler: async (args, ctx) => {
      const preset = getPreset(args.preset);
      const data = await readCues(ctx, args.sequence_id);
      const graph = await ctx.adapter.getProjectGraph();
      const report = lintCaptions(data.cues, {
        preset,
        style: graph.caption_style,
        ...(args.max_cps_override !== undefined ? { maxCpsOverride: args.max_cps_override } : {}),
        ...(Array.isArray(args.shot_changes_sec) ? { shotChangesSec: args.shot_changes_sec as number[] } : {}),
      });
      return { ok: true, revision: graph.revision, sequence_id: data.sequenceId, report };
    },
  }),

  tool('vizpex.captions.stats', {
    title: 'Caption statistics',
    summary: 'Compute cue count, total words, characters, cue duration, average CPS and WPM for the sequence captions.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.compliance',
    domain: 'captions',
    tags: ['captions', 'stats', 'cps', 'wpm', 'readability', 'read'],
    input_schema: obj({ sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const data = await readCues(ctx, args.sequence_id);
      let totalDuration = 0;
      let words = 0;
      let chars = 0;
      let maxCps = 0;
      for (const cue of data.cues) {
        const duration = Math.max(0.001, cue.end_sec - cue.start_sec);
        const spoken = cue.text.replace(/\[[^\]]*\]/g, ' ').replace(/^[A-Z][A-Z0-9 .&'()-]{0,31}:\s*/, '').trim();
        const wordCount = spoken === '' ? 0 : spoken.split(/\s+/).length;
        const charCount = spoken.replace(/\s+/g, '').length;
        totalDuration += duration;
        words += wordCount;
        chars += charCount;
        maxCps = Math.max(maxCps, charCount / duration);
      }
      return {
        ok: true,
        revision: data.revision,
        sequence_id: data.sequenceId,
        cue_count: data.cues.length,
        word_count: words,
        character_count: chars,
        total_cue_duration_sec: Number(totalDuration.toFixed(3)),
        average_words_per_cue: data.cues.length > 0 ? Number((words / data.cues.length).toFixed(2)) : 0,
        average_cps: totalDuration > 0 ? Number((chars / totalDuration).toFixed(2)) : 0,
        max_cps: Number(maxCps.toFixed(2)),
        average_wpm: totalDuration > 0 ? Number(((words / totalDuration) * 60).toFixed(1)) : 0,
        first_cue_start_sec: data.cues[0]?.start_sec ?? null,
        last_cue_end_sec: data.cues[data.cues.length - 1]?.end_sec ?? null,
      };
    },
  }),

  tool('vizpex.captions.export_text', {
    title: 'Export captions as text',
    summary: 'Render the sequence captions as SRT, WebVTT or ASS text using the project caption style (for ASS) without touching the filesystem.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'captions.export',
    domain: 'captions',
    tags: ['captions', 'export', 'srt', 'vtt', 'ass', 'sidecar'],
    input_schema: obj({ format: s.enum('Subtitle format.', ['srt', 'vtt', 'ass'], { default: 'srt' }), sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const data = await readCues(ctx, seq.id);
      const format = (args.format ?? 'srt') as 'srt' | 'vtt' | 'ass';
      const content = renderCueFile(data.cues, format, graph.caption_style, seq.width, seq.height);
      return { ok: true, revision: graph.revision, sequence_id: seq.id, format, cue_count: data.cues.length, content };
    },
  }),

  tool('vizpex.captions.export_file', {
    title: 'Export captions to a sidecar file',
    summary: 'Write SRT, WebVTT or ASS caption sidecars for a sequence to disk (creates parent directories).',
    side_effect: 'filesystem',
    category: 'captions.export',
    domain: 'captions',
    tags: ['captions', 'export', 'srt', 'vtt', 'ass', 'sidecar', 'file'],
    input_schema: obj(
      { format: s.enum('Subtitle format.', ['srt', 'vtt', 'ass'], { default: 'srt' }), output_path: s.str('Destination file path (local).', { minLength: 1 }), sequence_id: SEQUENCE_ID },
      ['output_path'],
    ),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const data = await readCues(ctx, seq.id);
      const format = (args.format ?? 'srt') as 'srt' | 'vtt' | 'ass';
      const content = renderCueFile(data.cues, format, graph.caption_style, seq.width, seq.height);
      await mkdir(dirname(args.output_path), { recursive: true });
      await writeFile(args.output_path, content, 'utf8');
      return { ok: true, revision: graph.revision, sequence_id: seq.id, format, output_path: args.output_path, cue_count: data.cues.length, bytes: Buffer.byteLength(content, 'utf8') };
    },
  }),

  tool('vizpex.captions.transcribe', {
    title: 'Transcribe media with local faster-whisper',
    summary: 'Transcribe a local audio/video file with faster-whisper (no paid API), write JSON + SRT sidecars, and optionally replace the timeline captions in the same call.',
    side_effect: 'filesystem',
    category: 'captions.transcribe',
    domain: 'captions',
    tags: ['captions', 'transcribe', 'whisper', 'faster-whisper', 'speech', 'local', 'srt'],
    estimated_seconds: 45,
    input_schema: obj(
      {
        media_path: s.str('Local path to the audio or video file to transcribe.', { minLength: 1 }),
        language: s.str('Spoken language code (for example en, hi, es). Omit to auto-detect.'),
        model: s.str('faster-whisper model name (tiny, base, small, medium, large-v3).', { default: 'base' }),
        device: s.enum('Inference device.', ['auto', 'cpu', 'cuda'], { default: 'auto' }),
        compute_type: s.str('CTranslate2 compute type (int8, int8_float16, float16, float32).', { default: 'int8' }),
        max_words_per_line: s.int('Split long segments so each cue has at most this many words (2–12).', { min: 2, max: 12, default: 7 }),
        import_to_timeline: s.bool('Replace the sequence captions with the transcript (requires expected_revision).', { default: false }),
        sequence_id: SEQUENCE_ID,
        output_dir: s.str('Directory for JSON/SRT sidecars (defaults to <stateDir>/captions).'),
        expected_revision: EXPECTED_REVISION,
      },
      ['media_path'],
    ),
    handler: async (args, ctx) => {
      const importCues = args.import_to_timeline === true;
      if (importCues && (ctx.expectedRevision === undefined && args.expected_revision === undefined)) {
        throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'import_to_timeline=true requires expected_revision.');
      }
      const outDir = args.output_dir ?? join(ctx.config.stateDir, 'captions');
      await mkdir(outDir, { recursive: true });
      const stem = basename(args.media_path, extname(args.media_path)).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60) || 'transcript';
      const jsonPath = join(outDir, `${stem}.transcript.json`);
      const srtPath = join(outDir, `${stem}.srt`);
      const vttPath = join(outDir, `${stem}.vtt`);
      const scriptArgs = [
        scriptPath('transcribe_media.py'),
        '--input', String(args.media_path),
        '--model', String(args.model ?? ctx.config.whisper.model),
        '--device', String(args.device ?? ctx.config.whisper.device),
        '--compute-type', String(args.compute_type ?? ctx.config.whisper.computeType),
        '--max-words-per-line', String(args.max_words_per_line ?? 7),
        '--output-json', jsonPath,
        '--output-srt', srtPath,
        '--output-vtt', vttPath,
        ...(args.language ? ['--language', String(args.language)] : []),
        ...(ctx.config.ffmpegPath !== 'ffmpeg' ? ['--ffmpeg', ctx.config.ffmpegPath] : []),
      ];
      const result = await runProcess(ctx.config.pythonPath, scriptArgs, { timeoutMs: ctx.config.ffmpegTimeoutMs, maxBufferBytes: 16 * 1024 * 1024 });
      const transcript = transcribeCuesFromStdout(result.stdout);
      const base = {
        media_path: args.media_path,
        language: transcript.language ?? args.language ?? null,
        duration_sec: transcript.duration_sec ?? null,
        model: transcript.model ?? args.model ?? ctx.config.whisper.model,
        cue_count: transcript.cues.length,
        cues: transcript.cues,
        files: { json: jsonPath, srt: srtPath, vtt: vttPath },
      };
      if (!importCues) {
        return { ok: true, imported: false, ...base };
      }
      const data = await readCues(ctx, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        {
          op: 'caption.replace',
          sequence_id: data.sequenceId,
          cues: toPatchCues(transcript.cues),
          language: transcript.language ?? args.language ?? data.language ?? 'en',
        },
      ]);
      return { ...appliedResponse(applied, {}), ok: true, imported: true, sequence_id: data.sequenceId, ...base };
    },
  }),
];

export function buildCaptionTools(): ToolDefinition[] {
  return [...buildStyleMatrixTools(), ...extraTools];
}

export type { EditorPatch };
