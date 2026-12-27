import type { EditorPatch, Interpolation, PropertyValue } from '../../adapter/types.js';
import { tool } from '../define.js';
import { obj, s, type JsonSchema } from '../json-schema.js';
import {
  ENUM_CLIP_PROPERTIES,
  KEYFRAME_PROPERTIES,
  NUMERIC_CLIP_PROPERTIES,
  type EnumPropertySpec,
  type NumericPropertySpec,
} from '../matrices.js';
import type { ToolDefinition } from '../types.js';
import {
  applyAndReadback,
  appliedResponse,
  clipSummary,
  findClipAnywhere,
  findClipInSequence,
  lastTargetId,
  sequenceById,
} from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const CLIP_ID_REQUIRED = s.str('Target clip id.', { minLength: 1 });
const INTERPOLATIONS = ['linear', 'hold', 'bezier', 'spring'] as const;
const EASING_NAMES = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'back-out', 'expo-out', 'spring'] as const;

const springSchema = obj(
  {
    damping: s.num('Damping ratio (higher = less bounce).', { min: 0, max: 200 }),
    stiffness: s.num('Spring stiffness (higher = faster settle).', { min: 0, max: 2000 }),
    mass: s.num('Optional spring mass.', { min: 0.01, max: 100 }),
    overshoot_clamping: s.bool('When true, the spring does not overshoot its target.'),
  },
  ['damping', 'stiffness'],
);

const propertyValueSchema: JsonSchema = s.any('Property value (number, string, boolean, null, or a small array/object of numbers/strings/booleans).', [
  { type: 'number' },
  { type: 'string' },
  { type: 'boolean' },
  { type: 'null' },
  { type: 'array' },
  { type: 'object' },
]);

function readClipKeyframes(graph: Parameters<typeof findClipAnywhere>[0], clipId: string, property?: string): Array<Record<string, unknown>> {
  const { clip } = findClipAnywhere(graph, clipId);
  return clip.keyframes.filter((kf) => !property || kf.property === property).map((kf) => ({ ...kf }));
}

function numericPropertyTools(spec: NumericPropertySpec): ToolDefinition[] {
  const base = {
    category: `clip.${spec.group}`,
    tags: ['clip', 'property', spec.key, spec.group, spec.unit, 'transform'],
  } as const;
  const tools: ToolDefinition[] = [
    tool(`vizpex.clip.set_${spec.key}`, {
      ...base,
      title: `Set ${spec.label.toLowerCase()}`,
      summary: `Set clip property ${spec.key} (${spec.unit}, range ${spec.min}..${spec.max}). ${spec.description}`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          value: s.num(`${spec.label} in ${spec.unit}. ${spec.description}`, { min: spec.min, max: spec.max }),
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'value', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'clip.set_property', clip_id: args.clip_id, property: spec.key, value: args.value }]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        return appliedResponse(applied, { clip_id: clip.id, property: spec.key, value: clip.properties[spec.key] ?? null, unit: spec.unit });
      },
    }),
    tool(`vizpex.clip.nudge_${spec.key}`, {
      ...base,
      title: `Nudge ${spec.label.toLowerCase()}`,
      summary: `Add delta to clip property ${spec.key} and clamp to ${spec.min}..${spec.max} ${spec.unit}. ${spec.description}`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          delta: s.num(`Amount to add to ${spec.key} (${spec.unit}); negative values decrease it.`),
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'delta', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [
          { op: 'clip.nudge_property', clip_id: args.clip_id, property: spec.key, delta: args.delta, min: spec.min, max: spec.max },
        ]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        return appliedResponse(applied, { clip_id: clip.id, property: spec.key, delta: args.delta, value: clip.properties[spec.key] ?? null, unit: spec.unit });
      },
    }),
    tool(`vizpex.clip.reset_${spec.key}`, {
      ...base,
      title: `Reset ${spec.label.toLowerCase()}`,
      summary: `Reset clip property ${spec.key} to its default (${spec.default}${spec.unit === 'normalized' || spec.unit === 'multiplier' || spec.unit === 'ratio' ? '' : ` ${spec.unit}`}) by removing the override.`,
      side_effect: 'project',
      input_schema: obj({ clip_id: CLIP_ID_REQUIRED, expected_revision: EXPECTED_REVISION }, ['clip_id', 'expected_revision']),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'clip.reset_property', clip_id: args.clip_id, property: spec.key }]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        return appliedResponse(applied, { clip_id: clip.id, property: spec.key, reset: true, value: clip.properties[spec.key] ?? null, default: spec.default });
      },
    }),
  ];
  return tools;
}

function keyframeTools(spec: NumericPropertySpec): ToolDefinition[] {
  const key = spec.key;
  const base = {
    category: 'keyframe',
    tags: ['keyframe', 'animation', key, spec.group],
  } as const;
  const easingSchema = s.enum('Named easing for bezier/spring interpolation.', EASING_NAMES);
  return [
    tool(`vizpex.keyframe.set_${key}`, {
      ...base,
      title: `Keyframe ${spec.label.toLowerCase()}`,
      summary: `Create or update a ${key} keyframe at clip-local seconds (0 = clip start). Value range ${spec.min}..${spec.max} ${spec.unit}.`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          time_sec: s.num('Keyframe time in seconds relative to the clip start (0 .. clip duration).', { min: 0 }),
          value: s.num(`Keyframe value for ${key} (${spec.unit}).`, { min: spec.min, max: spec.max }),
          interpolation: s.enum('Interpolation mode toward the next keyframe.', INTERPOLATIONS, { default: 'linear' }),
          easing: easingSchema,
          spring: springSchema,
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'time_sec', 'value', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const spring = args.spring
          ? {
              damping: args.spring.damping as number,
              stiffness: args.spring.stiffness as number,
              ...(args.spring.mass !== undefined ? { mass: args.spring.mass as number } : {}),
              ...(args.spring.overshoot_clamping !== undefined ? { overshootClamping: args.spring.overshoot_clamping as boolean } : {}),
            }
          : undefined;
        const applied = await applyAndReadback(ctx, [
          {
            op: 'keyframe.set',
            clip_id: args.clip_id,
            property: key,
            time_sec: args.time_sec,
            value: args.value,
            interpolation: (args.interpolation ?? 'linear') as Interpolation,
            ...(args.easing !== undefined ? { easing: args.easing as string } : {}),
            ...(spring ? { spring } : {}),
          },
        ]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        const keyframe = clip.keyframes.find((kf) => kf.property === key && Math.abs(kf.time_sec - args.time_sec) <= 1e-4) ?? null;
        return appliedResponse(applied, { clip_id: clip.id, property: key, keyframe, keyframe_count: clip.keyframes.length });
      },
    }),
    tool(`vizpex.keyframe.remove_${key}`, {
      ...base,
      title: `Remove ${spec.label.toLowerCase()} keyframe(s)`,
      summary: `Remove the ${key} keyframe at time_sec, or every ${key} keyframe on the clip when time_sec is omitted.`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          time_sec: s.num('Clip-local keyframe time to remove. Omit to remove all keyframes for this property.', { min: 0 }),
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [
          { op: 'keyframe.remove', clip_id: args.clip_id, property: key, ...(args.time_sec !== undefined ? { time_sec: args.time_sec } : {}) },
        ]);
        return appliedResponse(applied, { clip_id: args.clip_id, property: key, remaining_keyframes: readClipKeyframes(applied.graph, args.clip_id, key) });
      },
    }),
    tool(`vizpex.keyframe.clear_${key}`, {
      ...base,
      title: `Clear all ${spec.label.toLowerCase()} keyframes`,
      summary: `Clear every ${key} keyframe on the clip, keeping other animated properties untouched.`,
      side_effect: 'project',
      input_schema: obj({ clip_id: CLIP_ID_REQUIRED, expected_revision: EXPECTED_REVISION }, ['clip_id', 'expected_revision']),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'keyframe.clear', clip_id: args.clip_id, property: key }]);
        return appliedResponse(applied, { clip_id: args.clip_id, property: key, remaining_keyframes: readClipKeyframes(applied.graph, args.clip_id) });
      },
    }),
    tool(`vizpex.keyframe.shift_${key}`, {
      ...base,
      title: `Shift ${spec.label.toLowerCase()} keyframes`,
      summary: `Move all ${key} keyframes by delta_sec (clip-local seconds); fails if any keyframe would leave the clip duration.`,
      side_effect: 'project',
      input_schema: obj(
        { clip_id: CLIP_ID_REQUIRED, delta_sec: s.num('Seconds to add to every keyframe time (negative shifts earlier).'), expected_revision: EXPECTED_REVISION },
        ['clip_id', 'delta_sec', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'keyframe.shift', clip_id: args.clip_id, property: key, delta_sec: args.delta_sec }]);
        return appliedResponse(applied, { clip_id: args.clip_id, property: key, shift_sec: args.delta_sec, keyframes: readClipKeyframes(applied.graph, args.clip_id, key) });
      },
    }),
    tool(`vizpex.keyframe.scale_values_${key}`, {
      ...base,
      title: `Scale ${spec.label.toLowerCase()} keyframe values`,
      summary: `Transform every ${key} keyframe value with value * factor + offset (for example factor 1.1 to punch up a zoom).`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          factor: s.num('Multiplier applied to each keyframe value.', { min: -100, max: 100 }),
          offset: s.num('Constant added after the multiplier.', { default: 0 }),
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'factor', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [
          { op: 'keyframe.scale_values', clip_id: args.clip_id, property: key, factor: args.factor, offset: args.offset ?? 0 },
        ]);
        return appliedResponse(applied, { clip_id: args.clip_id, property: key, factor: args.factor, offset: args.offset ?? 0, keyframes: readClipKeyframes(applied.graph, args.clip_id, key) });
      },
    }),
    tool(`vizpex.keyframe.ease_${key}`, {
      ...base,
      title: `Set easing on ${spec.label.toLowerCase()} keyframes`,
      summary: `Apply an interpolation mode (linear, hold, bezier, spring) and optional named easing to every ${key} keyframe on the clip.`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          interpolation: s.enum('Interpolation mode to apply.', INTERPOLATIONS, { default: 'bezier' }),
          easing: easingSchema,
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [
          {
            op: 'keyframe.ease',
            clip_id: args.clip_id,
            property: key,
            interpolation: (args.interpolation ?? 'bezier') as Interpolation,
            ...(args.easing !== undefined ? { easing: args.easing as string } : {}),
          },
        ]);
        return appliedResponse(applied, { clip_id: args.clip_id, property: key, keyframes: readClipKeyframes(applied.graph, args.clip_id, key) });
      },
    }),
  ];
}

function enumPropertyTools(spec: EnumPropertySpec): ToolDefinition[] {
  const base = { category: 'clip.enum', tags: ['clip', 'property', spec.key, 'enum', 'look'] } as const;
  return [
    tool(`vizpex.clip.set_${spec.key}`, {
      ...base,
      title: `Set ${spec.label.toLowerCase()}`,
      summary: `Set clip property ${spec.key} to one of: ${spec.values.join(', ')}. ${spec.description}`,
      side_effect: 'project',
      input_schema: obj(
        {
          clip_id: CLIP_ID_REQUIRED,
          value: s.enum(`${spec.label}. ${spec.description}`, spec.values),
          expected_revision: EXPECTED_REVISION,
        },
        ['clip_id', 'value', 'expected_revision'],
      ),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'clip.set_property', clip_id: args.clip_id, property: spec.key, value: args.value }]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        return appliedResponse(applied, { clip_id: clip.id, property: spec.key, value: clip.properties[spec.key] ?? null });
      },
    }),
    tool(`vizpex.clip.reset_${spec.key}`, {
      ...base,
      title: `Reset ${spec.label.toLowerCase()}`,
      summary: `Reset ${spec.key} to its default "${spec.default}". ${spec.description}`,
      side_effect: 'project',
      input_schema: obj({ clip_id: CLIP_ID_REQUIRED, expected_revision: EXPECTED_REVISION }, ['clip_id', 'expected_revision']),
      handler: async (args, ctx) => {
        const applied = await applyAndReadback(ctx, [{ op: 'clip.reset_property', clip_id: args.clip_id, property: spec.key }]);
        const { clip } = findClipAnywhere(applied.graph, args.clip_id);
        return appliedResponse(applied, { clip_id: clip.id, property: spec.key, reset: true, value: clip.properties[spec.key] ?? null, default: spec.default });
      },
    }),
  ];
}

const mediaKindValues = ['video', 'audio', 'image', 'title', 'graphic', 'generated'] as const;

const clipLifecycleTools: ToolDefinition[] = [
  tool('vizpex.clip.get', {
    title: 'Get clip',
    summary: 'Return one clip with its track, sequence, timing, properties, keyframes and effects.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['clip', 'read', 'inspect'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED }, ['clip_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const located = findClipAnywhere(graph, args.clip_id);
      return {
        ok: true,
        revision: graph.revision,
        sequence_id: located.sequence.id,
        track_id: located.track.id,
        clip: clipSummary(located.clip, located.track),
        keyframes: located.clip.keyframes,
        effects: located.clip.effects,
        properties: located.clip.properties,
      };
    },
  }),

  tool('vizpex.clip.add', {
    title: 'Add clip to timeline',
    summary: 'Place a video, audio, image, title or generated clip on a sequence track. Defaults to the matching track kind (V1/A1/G1).',
    side_effect: 'project',
    tags: ['clip', 'add', 'place', 'timeline', 'media'],
    input_schema: obj(
      {
        sequence_id: s.str('Target sequence id (defaults to the active sequence).'),
        track_id: s.str('Explicit target track id. Omit to use the default track for the media kind.'),
        clip_id: s.str('Optional explicit clip id (must be unique in the project).'),
        name: s.str('Clip name shown in the timeline.', { minLength: 1, maxLength: 120 }),
        media_path: s.str('Absolute path (or URL) of the source media. Omit for titles and generated clips.'),
        media_kind: s.enum('Media kind of the clip.', mediaKindValues, { default: 'video' }),
        start_sec: s.num('Timeline start in seconds (>= 0).', { min: 0 }),
        end_sec: s.num('Timeline end in seconds (must be greater than start_sec).', { exclusiveMin: 0 }),
        source_in_sec: s.num('Source in-point in seconds (defaults to start_sec).', { min: 0 }),
        source_out_sec: s.num('Source out-point in seconds (defaults to source_in_sec + duration).', { min: 0 }),
        enabled: s.bool('Whether the clip renders.', { default: true }),
        properties: { type: 'object', description: 'Initial clip properties (e.g. {"position_x":0.5,"scale":1.1,"speed":1}).', additionalProperties: true },
        expected_revision: EXPECTED_REVISION,
      },
      ['name', 'start_sec', 'end_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const properties = (args.properties ?? {}) as Record<string, PropertyValue>;
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.track_id ? { track_id: args.track_id } : {}),
          clip: {
            ...(args.clip_id ? { id: args.clip_id } : {}),
            name: args.name,
            ...(args.media_path !== undefined ? { media_path: args.media_path } : {}),
            media_kind: args.media_kind ?? 'video',
            start_sec: args.start_sec,
            end_sec: args.end_sec,
            ...(args.source_in_sec !== undefined ? { source_in_sec: args.source_in_sec } : {}),
            ...(args.source_out_sec !== undefined ? { source_out_sec: args.source_out_sec } : {}),
            enabled: args.enabled !== false,
            properties,
          },
        },
      ]);
      const clipId = lastTargetId(applied);
      const located = clipId ? findClipAnywhere(applied.graph, clipId) : null;
      return appliedResponse(applied, {
        clip_id: clipId ?? null,
        sequence_id: located?.sequence.id ?? null,
        track_id: located?.track.id ?? null,
        clip: located ? clipSummary(located.clip, located.track) : null,
      });
    },
  }),

  tool('vizpex.clip.add_title', {
    title: 'Add title clip',
    summary: 'Add a text/title clip on the graphic track with safe typography defaults. Position must stay inside the active delivery preset safe area.',
    side_effect: 'project',
    tags: ['clip', 'add', 'title', 'text', 'graphic', 'safe area'],
    input_schema: obj(
      {
        sequence_id: s.str('Target sequence id (defaults to active).'),
        track_id: s.str('Explicit graphic track id (defaults to G1/G2 or the lowest unlocked graphic track).'),
        clip_id: s.str('Optional explicit clip id.'),
        name: s.str('Clip name (defaults to the first 40 characters of text).', { maxLength: 120 }),
        text: s.str('Title text. Use \\n for line breaks.', { minLength: 1, maxLength: 500 }),
        start_sec: s.num('Timeline start in seconds.', { min: 0 }),
        end_sec: s.num('Timeline end in seconds.', { exclusiveMin: 0 }),
        position_x: s.num('Horizontal anchor as a fraction of frame width (0..1).', { min: -2, max: 3, default: 0.425 }),
        position_y: s.num('Vertical anchor as a fraction of frame height (0..1).', { min: -2, max: 3, default: 0.3 }),
        font_size_px: s.num('Font size in pixels at sequence resolution.', { min: 8, max: 600, default: 84 }),
        font_weight: s.num('Font weight (100-900).', { min: 100, max: 900, default: 800 }),
        text_color: s.str('Hex text colour (#RRGGBB).', { pattern: '^#[0-9a-fA-F]{6}$', default: '#FFFFFF' }),
        stroke_width_px: s.num('Outline width in pixels.', { min: 0, max: 200, default: 0 }),
        shadow_opacity: s.num('Drop-shadow opacity.', { min: 0, max: 1, default: 0.5 }),
        background_opacity: s.num('Backdrop box opacity (0 = none).', { min: 0, max: 1, default: 0 }),
        scale: s.num('Uniform scale multiplier.', { min: 0.01, max: 10, default: 1 }),
        uppercase: s.bool('Uppercase the title text.', { default: false }),
        expected_revision: EXPECTED_REVISION,
      },
      ['text', 'start_sec', 'end_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const rawText = String(args.text);
      const displayText = args.uppercase ? rawText.toUpperCase() : rawText;
      const properties: Record<string, PropertyValue> = {
        text: displayText,
        position_x: args.position_x ?? 0.425,
        position_y: args.position_y ?? 0.3,
        font_size_px: args.font_size_px ?? 84,
        font_weight: args.font_weight ?? 800,
        text_color: args.text_color ?? '#FFFFFF',
        stroke_width_px: args.stroke_width_px ?? 0,
        shadow_opacity: args.shadow_opacity ?? 0.5,
        background_opacity: args.background_opacity ?? 0,
        scale: args.scale ?? 1,
        fit_mode: 'contain',
        text_align: 'center',
      };
      const name = args.name ?? rawText.split('\n')[0]!.slice(0, 40) ?? 'Title';
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.track_id ? { track_id: args.track_id } : {}),
          clip: {
            ...(args.clip_id ? { id: args.clip_id } : {}),
            name,
            media_kind: 'title',
            start_sec: args.start_sec,
            end_sec: args.end_sec,
            enabled: true,
            properties,
          },
        },
      ]);
      const clipId = lastTargetId(applied);
      const located = clipId ? findClipAnywhere(applied.graph, clipId) : null;
      return appliedResponse(applied, { clip_id: clipId ?? null, track_id: located?.track.id ?? null, clip: located ? clipSummary(located.clip, located.track) : null });
    },
  }),

  tool('vizpex.clip.add_audio', {
    title: 'Add audio clip',
    summary: 'Place an audio clip on an audio track with optional gain, fades and trimming in one patch.',
    side_effect: 'project',
    tags: ['clip', 'add', 'audio', 'sfx', 'music', 'voiceover'],
    input_schema: obj(
      {
        sequence_id: s.str('Target sequence id (defaults to active).'),
        track_id: s.str('Explicit audio track id (defaults to A1 or the first unlocked audio track).'),
        clip_id: s.str('Optional explicit clip id.'),
        name: s.str('Clip name.', { minLength: 1, maxLength: 120 }),
        media_path: s.str('Path to the audio file (or a video file whose audio should be used).', { minLength: 1 }),
        start_sec: s.num('Timeline start in seconds.', { min: 0 }),
        end_sec: s.num('Timeline end in seconds.', { exclusiveMin: 0 }),
        source_in_sec: s.num('Source in-point in seconds.', { min: 0, default: 0 }),
        volume_db: s.num('Clip gain in dB.', { min: -60, max: 24, default: 0 }),
        fade_in_sec: s.num('Audio fade-in duration in seconds.', { min: 0, max: 60, default: 0 }),
        fade_out_sec: s.num('Audio fade-out duration in seconds.', { min: 0, max: 60, default: 0 }),
        pan: s.num('Stereo pan (-1 left .. +1 right).', { min: -1, max: 1, default: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['name', 'media_path', 'start_sec', 'end_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const properties: Record<string, PropertyValue> = {
        volume_db: args.volume_db ?? 0,
        fade_in_sec: args.fade_in_sec ?? 0,
        fade_out_sec: args.fade_out_sec ?? 0,
        pan: args.pan ?? 0,
      };
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.track_id ? { track_id: args.track_id } : {}),
          clip: {
            ...(args.clip_id ? { id: args.clip_id } : {}),
            name: args.name,
            media_path: args.media_path,
            media_kind: 'audio',
            start_sec: args.start_sec,
            end_sec: args.end_sec,
            source_in_sec: args.source_in_sec ?? 0,
            source_out_sec: (args.source_in_sec ?? 0) + (args.end_sec - args.start_sec),
            enabled: true,
            properties,
          },
        },
      ]);
      const clipId = lastTargetId(applied);
      const located = clipId ? findClipAnywhere(applied.graph, clipId) : null;
      if (located && located.track.kind !== 'audio') {
        throw new VizpexError('AUDIO_TRACK_REQUIRED', `Audio clips must be placed on an audio track; "${located.track.name}" is a ${located.track.kind} track.`);
      }
      return appliedResponse(applied, { clip_id: clipId ?? null, track_id: located?.track.id ?? null, clip: located ? clipSummary(located.clip, located.track) : null });
    },
  }),

  tool('vizpex.clip.update', {
    title: 'Update clip fields',
    summary: 'Update clip name, media path/kind, enabled flag, timing fields or target track id.',
    side_effect: 'project',
    tags: ['clip', 'update', 'timing', 'media'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        name: s.str('New clip name.', { minLength: 1, maxLength: 120 }),
        media_path: s.any('New media path, or null to clear.', [{ type: 'string' }, { type: 'null' }]),
        media_kind: s.enum('New media kind.', mediaKindValues),
        start_sec: s.num('New timeline start in seconds.', { min: 0 }),
        end_sec: s.num('New timeline end in seconds.', { exclusiveMin: 0 }),
        source_in_sec: s.num('New source in-point in seconds.', { min: 0 }),
        source_out_sec: s.num('New source out-point in seconds.', { min: 0 }),
        enabled: s.bool('Whether the clip renders.'),
        track_id: s.str('Move the clip to this track id (same kind compatibility rules apply).'),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const changes: Record<string, unknown> = {};
      for (const key of ['name', 'media_path', 'media_kind', 'start_sec', 'end_sec', 'source_in_sec', 'source_out_sec', 'enabled', 'track_id'] as const) {
        if (args[key] !== undefined) changes[key] = args[key];
      }
      if (Object.keys(changes).length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide at least one clip field to update.');
      const applied = await applyAndReadback(ctx, [{ op: 'clip.update', clip_id: args.clip_id, changes: changes as never }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, track_id: located.track.id, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.remove', {
    title: 'Remove clip',
    summary: 'Remove a clip from the timeline. Transitions and links that reference the clip are cleaned up automatically.',
    side_effect: 'project',
    tags: ['clip', 'remove', 'delete'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, expected_revision: EXPECTED_REVISION }, ['clip_id', 'expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.remove', clip_id: args.clip_id }]);
      return appliedResponse(applied, { removed_clip_id: args.clip_id });
    },
  }),

  tool('vizpex.clip.duplicate', {
    title: 'Duplicate clip',
    summary: 'Copy a clip (properties, keyframes and effects) to a new clip at an optional new start time or track.',
    side_effect: 'project',
    tags: ['clip', 'duplicate', 'copy', 'paste'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        new_start_sec: s.num('Timeline start for the copy (defaults to the source clip end_sec, i.e. append after).', { min: 0 }),
        target_track_id: s.str('Track id for the copy (defaults to the same track, or the matching default track if that one is locked).'),
        name: s.str('Name for the copy (defaults to "<name> copy").', { minLength: 1, maxLength: 120 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const located = findClipAnywhere(graph, args.clip_id);
      const duration = located.clip.end_sec - located.clip.start_sec;
      const start = args.new_start_sec ?? located.clip.end_sec;
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          sequence_id: located.sequence.id,
          ...(args.target_track_id ? { track_id: args.target_track_id } : located.track.locked || located.track.kind === 'audio' ? {} : { track_id: located.track.id }),
          clip: {
            name: args.name ?? `${located.clip.name} copy`,
            media_path: located.clip.media_path,
            media_kind: located.clip.media_kind,
            start_sec: start,
            end_sec: Number((start + duration).toFixed(6)),
            source_in_sec: located.clip.source_in_sec,
            source_out_sec: located.clip.source_out_sec,
            enabled: located.clip.enabled,
            properties: { ...located.clip.properties },
            keyframes: located.clip.keyframes.map(({ id: _id, ...rest }) => rest),
            effects: located.clip.effects.map(({ id: _id, ...rest }) => rest),
          },
        },
      ]);
      const newId = lastTargetId(applied);
      const created = newId ? findClipAnywhere(applied.graph, newId) : null;
      return appliedResponse(applied, { source_clip_id: args.clip_id, clip_id: newId ?? null, clip: created ? clipSummary(created.clip, created.track) : null });
    },
  }),

  tool('vizpex.clip.move', {
    title: 'Move clip',
    summary: 'Move a clip to a new timeline start time, optionally onto another compatible track.',
    side_effect: 'project',
    tags: ['clip', 'move', 'reposition', 'timeline'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, start_sec: s.num('New timeline start in seconds.', { min: 0 }), track_id: s.str('Optional destination track id.'), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'start_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.move', clip_id: args.clip_id, start_sec: args.start_sec, ...(args.track_id ? { track_id: args.track_id } : {}) }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, track_id: located.track.id, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.trim', {
    title: 'Trim clip',
    summary: 'Trim a clip edge or set explicit source in/out points. When only start_sec/end_sec are given the source range follows the edit.',
    side_effect: 'project',
    tags: ['clip', 'trim', 'in point', 'out point', 'edit'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        start_sec: s.num('New timeline start (trim in).', { min: 0 }),
        end_sec: s.num('New timeline end (trim out).', { exclusiveMin: 0 }),
        source_in_sec: s.num('Explicit source in-point.', { min: 0 }),
        source_out_sec: s.num('Explicit source out-point.', { min: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const hasEdit = ['start_sec', 'end_sec', 'source_in_sec', 'source_out_sec'].some((key) => args[key] !== undefined);
      if (!hasEdit) throw new VizpexError('INVALID_ARGUMENTS', 'Provide start_sec, end_sec, source_in_sec and/or source_out_sec.');
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.trim',
          clip_id: args.clip_id,
          ...(args.start_sec !== undefined ? { start_sec: args.start_sec } : {}),
          ...(args.end_sec !== undefined ? { end_sec: args.end_sec } : {}),
          ...(args.source_in_sec !== undefined ? { source_in_sec: args.source_in_sec } : {}),
          ...(args.source_out_sec !== undefined ? { source_out_sec: args.source_out_sec } : {}),
        },
      ]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.split', {
    title: 'Split clip at time',
    summary: 'Split a clip at an absolute timeline time strictly inside the clip; the right half keeps the name with " (2)" and inherits properties and effects.',
    side_effect: 'project',
    tags: ['clip', 'split', 'cut', 'razor'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, time_sec: s.num('Absolute timeline time in seconds where the clip is cut.', { min: 0 }), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'time_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.split', clip_id: args.clip_id, time_sec: args.time_sec }]);
      const [left, right] = applied.patchResult.changes;
      return appliedResponse(applied, {
        original_clip_id: left?.target_id ?? args.clip_id,
        new_clip_id: right?.target_id ?? null,
        clips: applied.graph.sequences.flatMap((seq) => seq.tracks.flatMap((track) => track.clips.filter((c) => c.id === left?.target_id || c.id === right?.target_id).map((c) => clipSummary(c, track)))),
      });
    },
  }),

  tool('vizpex.clip.set_speed', {
    title: 'Set clip speed',
    summary: 'Set clip playback speed (0.05x–100x). With ripple=true the clip duration changes so the full source range plays at the new speed; otherwise the source range is recomputed for the current duration.',
    side_effect: 'project',
    tags: ['clip', 'speed', 'retime', 'slow motion', 'timelapse'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        speed: s.num('Speed multiplier (1 = normal, 2 = double speed, 0.5 = half speed).', { min: 0.05, max: 100 }),
        ripple: s.bool('Ripple mode: keep the source range and change the clip duration.', { default: false }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'speed', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.set_speed', clip_id: args.clip_id, speed: args.speed, ...(args.ripple === true ? { ripple: true } : {}) }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, speed: args.speed, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.set_duration', {
    title: 'Set clip duration',
    summary: 'Set a clip duration in seconds (from its current start) and recompute the source out-point for the clip speed.',
    side_effect: 'project',
    tags: ['clip', 'duration', 'timing', 'extend'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, duration_sec: s.num('New duration in seconds (> 0).', { exclusiveMin: 0 }), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'duration_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.set_duration', clip_id: args.clip_id, duration_sec: args.duration_sec }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.ripple_delete', {
    title: 'Ripple delete range or clip',
    summary: 'Delete a time range (or a whole clip) on every unlocked track and close the gap by shifting later clips left. Locked tracks are untouched.',
    side_effect: 'project',
    tags: ['clip', 'ripple delete', 'remove', 'close gap'],
    input_schema: obj(
      {
        sequence_id: s.str('Sequence id (defaults to active).'),
        clip_id: s.str('Clip to delete; its timeline range is used when start_sec/end_sec are omitted.'),
        start_sec: s.num('Range start in seconds.', { min: 0 }),
        end_sec: s.num('Range end in seconds.', { exclusiveMin: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['expected_revision'],
    ),
    handler: async (args, ctx) => {
      if (args.clip_id === undefined && (args.start_sec === undefined || args.end_sec === undefined)) {
        throw new VizpexError('INVALID_ARGUMENTS', 'Provide clip_id, or both start_sec and end_sec.');
      }
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.ripple_delete',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.clip_id ? { clip_id: args.clip_id } : {}),
          ...(args.start_sec !== undefined ? { start_sec: args.start_sec } : {}),
          ...(args.end_sec !== undefined ? { end_sec: args.end_sec } : {}),
        },
      ]);
      const seq = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { sequence_id: seq.id, duration_sec: seq.duration_sec });
    },
  }),

  tool('vizpex.clip.link_proxy', {
    title: 'Link proxy media to clip',
    summary: 'Attach a generated proxy file path to a clip for lightweight playback.',
    side_effect: 'project',
    tags: ['clip', 'proxy', 'media', 'performance'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, proxy_path: s.str('Path to the proxy media file.', { minLength: 1 }), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'proxy_path', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.link_proxy', clip_id: args.clip_id, proxy_path: args.proxy_path }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, proxy_path: located.clip.proxy_path ?? args.proxy_path });
    },
  }),

  tool('vizpex.clip.set_enabled', {
    title: 'Enable or disable clip',
    summary: 'Toggle whether a clip renders on the timeline without deleting it.',
    side_effect: 'project',
    tags: ['clip', 'enable', 'disable', 'mute'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, enabled: s.bool('True to enable the clip, false to disable it.'), expected_revision: EXPECTED_REVISION }, ['clip_id', 'enabled', 'expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.update', clip_id: args.clip_id, changes: { enabled: args.enabled } }]);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, enabled: located.clip.enabled });
    },
  }),

  tool('vizpex.clip.set_title_text', {
    title: 'Set title text and styling',
    summary: 'Update the text of a title/graphic clip and optionally its font size, weight, colour, position and animation duration in one patch.',
    side_effect: 'project',
    tags: ['clip', 'title', 'text', 'typography', 'graphic'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        text: s.str('New title text.', { minLength: 1, maxLength: 500 }),
        font_size_px: s.num('Font size in pixels.', { min: 8, max: 600 }),
        font_weight: s.num('Font weight (100-900).', { min: 100, max: 900 }),
        text_color: s.str('Hex text colour (#RRGGBB).', { pattern: '^#[0-9a-fA-F]{6}$' }),
        position_x: s.num('Horizontal anchor fraction (0..1).', { min: -2, max: 3 }),
        position_y: s.num('Vertical anchor fraction (0..1).', { min: -2, max: 3 }),
        stroke_width_px: s.num('Outline width in pixels.', { min: 0, max: 200 }),
        shadow_opacity: s.num('Drop-shadow opacity.', { min: 0, max: 1 }),
        background_opacity: s.num('Backdrop opacity.', { min: 0, max: 1 }),
        animation_duration_frames: s.int('Entrance animation length in frames.', { min: 1, max: 90 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'text', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const patches: EditorPatch[] = [{ op: 'clip.set_property', clip_id: args.clip_id, property: 'text', value: args.text }];
      for (const key of [
        'font_size_px',
        'font_weight',
        'text_color',
        'position_x',
        'position_y',
        'stroke_width_px',
        'shadow_opacity',
        'background_opacity',
        'animation_duration_frames',
      ] as const) {
        if (args[key] !== undefined) patches.push({ op: 'clip.set_property', clip_id: args.clip_id, property: key, value: args[key] });
      }
      const applied = await applyAndReadback(ctx, patches);
      const located = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, text: located.clip.properties.text ?? null, clip: clipSummary(located.clip, located.track) });
    },
  }),

  tool('vizpex.clip.set_property', {
    title: 'Set any clip property',
    summary: 'Set an arbitrary snake_case clip property (number, string, boolean, null, array or object). Use the dedicated set_<property> tools for validated ranges.',
    side_effect: 'project',
    tags: ['clip', 'property', 'generic', 'advanced'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        property: s.str('Property name in snake_case (e.g. scale, opacity, blend_mode, text, LUT-style keys).', { pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }),
        value: propertyValueSchema,
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'property', 'value', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.set_property', clip_id: args.clip_id, property: args.property, value: args.value }]);
      const { clip } = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, value: clip.properties[args.property] ?? null });
    },
  }),

  tool('vizpex.clip.reset_property', {
    title: 'Reset any clip property',
    summary: 'Remove an arbitrary clip property override so the clip falls back to the default value.',
    side_effect: 'project',
    tags: ['clip', 'property', 'reset', 'generic'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, property: s.str('Property name in snake_case.', { pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'property', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.reset_property', clip_id: args.clip_id, property: args.property }]);
      const { clip } = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, reset: true, value: clip.properties[args.property] ?? null });
    },
  }),

  tool('vizpex.clip.add_effect', {
    title: 'Add clip effect',
    summary: 'Attach an effect (by type and parameters) to a clip, for example "gaussian_blur", "lut", "glow" or "film_grain".',
    side_effect: 'project',
    tags: ['clip', 'effect', 'fx', 'filter'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        type: s.str('Effect type identifier (snake_case).', { pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }),
        params: { type: 'object', description: 'Effect parameters (numbers, strings, booleans).', additionalProperties: true },
        enabled: s.bool('Whether the effect is active.', { default: true }),
        effect_id: s.str('Optional explicit effect id.'),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'type', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add_effect',
          clip_id: args.clip_id,
          effect: {
            type: args.type,
            params: (args.params ?? {}) as Record<string, PropertyValue>,
            enabled: args.enabled !== false,
            ...(args.effect_id ? { id: args.effect_id } : {}),
          },
        },
      ]);
      const { clip } = findClipAnywhere(applied.graph, args.clip_id);
      const effectId = lastTargetId(applied);
      return appliedResponse(applied, { clip_id: args.clip_id, effect_id: effectId ?? null, effects: clip.effects });
    },
  }),

  tool('vizpex.clip.remove_effect', {
    title: 'Remove clip effect',
    summary: 'Remove an effect from a clip by effect id.',
    side_effect: 'project',
    tags: ['clip', 'effect', 'fx', 'remove'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, effect_id: s.str('Effect id to remove.', { minLength: 1 }), expected_revision: EXPECTED_REVISION }, ['clip_id', 'effect_id', 'expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'clip.remove_effect', clip_id: args.clip_id, effect_id: args.effect_id }]);
      const { clip } = findClipAnywhere(applied.graph, args.clip_id);
      return appliedResponse(applied, { clip_id: args.clip_id, removed_effect_id: args.effect_id, effects: clip.effects });
    },
  }),

  tool('vizpex.clip.list_effects', {
    title: 'List clip effects',
    summary: 'List the effects attached to a clip with their parameters and enabled state.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['clip', 'effect', 'list', 'read'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED }, ['clip_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { clip } = findClipAnywhere(graph, args.clip_id);
      return { ok: true, revision: graph.revision, clip_id: clip.id, count: clip.effects.length, effects: clip.effects };
    },
  }),

  tool('vizpex.clip.list_keyframes', {
    title: 'List clip keyframes',
    summary: 'List every keyframe on a clip in timeline order, optionally filtered by property.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['clip', 'keyframe', 'list', 'animation', 'read'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, property: s.str('Optional property filter (snake_case).', { pattern: '^[a-z][a-z0-9_]*$' }) }, ['clip_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { clip } = findClipAnywhere(graph, args.clip_id);
      const keyframes = clip.keyframes.filter((kf) => !args.property || kf.property === args.property);
      return {
        ok: true,
        revision: graph.revision,
        clip_id: clip.id,
        clip_duration_sec: Number((clip.end_sec - clip.start_sec).toFixed(6)),
        count: keyframes.length,
        keyframes,
      };
    },
  }),

  tool('vizpex.clip.get_keyframe_value', {
    title: 'Evaluate clip property at time',
    summary: 'Evaluate a clip property at a timeline time by interpolating its keyframes (linear, hold or cubic-bezier easing); falls back to the static property value.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['clip', 'keyframe', 'evaluate', 'sample', 'read'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, property: s.str('Property to evaluate.', { pattern: '^[a-z][a-z0-9_]*$' }), time_sec: s.num('Absolute timeline time in seconds.', { min: 0 }) },
      ['clip_id', 'property', 'time_sec'],
    ),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { clip } = findClipAnywhere(graph, args.clip_id);
      const stat = clip.properties[args.property];
      const keyframes = clip.keyframes.filter((kf) => kf.property === args.property).sort((a, b) => a.time_sec - b.time_sec);
      const localTime = args.time_sec - clip.start_sec;
      if (keyframes.length === 0) {
        return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: localTime, source: 'static', value: stat === undefined ? null : stat };
      }
      const first = keyframes[0]!;
      const last = keyframes[keyframes.length - 1]!;
      if (localTime <= first.time_sec) return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: localTime, source: 'keyframe', value: first.value };
      if (localTime >= last.time_sec) return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: localTime, source: 'keyframe', value: last.value };
      let a = first;
      let b = last;
      for (let i = 0; i < keyframes.length - 1; i += 1) {
        if (keyframes[i]!.time_sec <= localTime && localTime <= keyframes[i + 1]!.time_sec) {
          a = keyframes[i]!;
          b = keyframes[i + 1]!;
          break;
        }
      }
      if (typeof a.value !== 'number' || typeof b.value !== 'number') {
        return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: localTime, source: 'keyframe', value: a.value, note: 'Non-numeric keyframes use hold interpolation.' };
      }
      const span = b.time_sec - a.time_sec;
      let progress = span <= 0 ? 1 : (localTime - a.time_sec) / span;
      if (a.interpolation === 'hold') {
        return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: localTime, source: 'keyframe', value: a.value, interpolation: 'hold' };
      }
      if (a.interpolation === 'bezier' && a.easing) {
        const [x1, y1, x2, y2] = a.easing;
        // Solve x(t) = progress with bisection, then evaluate y(t).
        let lo = 0;
        let hi = 1;
        let t = progress;
        for (let i = 0; i < 30; i += 1) {
          t = (lo + hi) / 2;
          const x = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3;
          if (x < progress) lo = t;
          else hi = t;
        }
        progress = 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3;
      }
      const value = Number((a.value + (b.value - a.value) * progress).toFixed(6));
      return { ok: true, clip_id: clip.id, property: args.property, time_sec: args.time_sec, local_time_sec: Number(localTime.toFixed(6)), source: 'keyframe', value, interpolation: a.interpolation, from: a.value, to: b.value };
    },
  }),

  tool('vizpex.keyframe.list', {
    title: 'List keyframes for any property',
    summary: 'List keyframes of a clip for an arbitrary property (including custom snake_case properties), or all keyframes when property is omitted.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['keyframe', 'list', 'read', 'animation'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, property: s.str('Optional property filter.', { pattern: '^[a-z][a-z0-9_]*$' }) }, ['clip_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { clip } = findClipAnywhere(graph, args.clip_id);
      const keyframes = clip.keyframes.filter((kf) => !args.property || kf.property === args.property);
      return { ok: true, revision: graph.revision, clip_id: clip.id, property: args.property ?? null, count: keyframes.length, keyframes };
    },
  }),

  tool('vizpex.keyframe.set', {
    title: 'Set keyframe (generic property)',
    summary: 'Create or update a keyframe on any clip property (including text/graphic properties not covered by the typed keyframe tools).',
    side_effect: 'project',
    tags: ['keyframe', 'set', 'generic', 'animation'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        property: s.str('Property to animate.', { pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }),
        time_sec: s.num('Clip-local time in seconds.', { min: 0 }),
        value: propertyValueSchema,
        interpolation: s.enum('Interpolation mode.', INTERPOLATIONS, { default: 'linear' }),
        easing: s.enum('Named easing.', EASING_NAMES),
        spring: springSchema,
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'property', 'time_sec', 'value', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const spring = args.spring
        ? {
            damping: args.spring.damping as number,
            stiffness: args.spring.stiffness as number,
            ...(args.spring.mass !== undefined ? { mass: args.spring.mass as number } : {}),
            ...(args.spring.overshoot_clamping !== undefined ? { overshootClamping: args.spring.overshoot_clamping as boolean } : {}),
          }
        : undefined;
      const applied = await applyAndReadback(ctx, [
        {
          op: 'keyframe.set',
          clip_id: args.clip_id,
          property: args.property,
          time_sec: args.time_sec,
          value: args.value,
          interpolation: (args.interpolation ?? 'linear') as Interpolation,
          ...(args.easing !== undefined ? { easing: args.easing as string } : {}),
          ...(spring ? { spring } : {}),
        },
      ]);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, keyframes: readClipKeyframes(applied.graph, args.clip_id, args.property) });
    },
  }),

  tool('vizpex.keyframe.set_bezier_easing', {
    title: 'Set custom cubic-bezier easing',
    summary: 'Apply a custom four-number cubic-bezier tuple (for example [0.34, 1.56, 0.64, 1] for overshoot) to every keyframe of a property.',
    side_effect: 'project',
    tags: ['keyframe', 'easing', 'bezier', 'curve', 'animation'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        property: s.str('Property whose keyframes receive the easing.', { pattern: '^[a-z][a-z0-9_]*$' }),
        x1: s.num('First control point X.', { min: 0, max: 1 }),
        y1: s.num('First control point Y.', { min: -5, max: 5 }),
        x2: s.num('Second control point X.', { min: 0, max: 1 }),
        y2: s.num('Second control point Y.', { min: -5, max: 5 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'property', 'x1', 'y1', 'x2', 'y2', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        { op: 'keyframe.ease', clip_id: args.clip_id, property: args.property, interpolation: 'bezier', easing: [args.x1, args.y1, args.x2, args.y2] },
      ]);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, easing: [args.x1, args.y1, args.x2, args.y2], keyframes: readClipKeyframes(applied.graph, args.clip_id, args.property) });
    },
  }),

  tool('vizpex.keyframe.shift_all', {
    title: 'Shift all keyframes on a clip',
    summary: 'Shift every keyframe (optionally for a single property) by delta_sec; fails if any keyframe would leave the clip duration.',
    side_effect: 'project',
    tags: ['keyframe', 'shift', 'retime', 'animation'],
    input_schema: obj(
      { clip_id: CLIP_ID_REQUIRED, property: s.str('Optional property filter.', { pattern: '^[a-z][a-z0-9_]*$' }), delta_sec: s.num('Seconds to add to keyframe times.'), expected_revision: EXPECTED_REVISION },
      ['clip_id', 'delta_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'keyframe.shift', clip_id: args.clip_id, ...(args.property ? { property: args.property } : {}), delta_sec: args.delta_sec }]);
      return appliedResponse(applied, { clip_id: args.clip_id, shift_sec: args.delta_sec, keyframes: readClipKeyframes(applied.graph, args.clip_id) });
    },
  }),

  tool('vizpex.keyframe.remove', {
    title: 'Remove keyframe (generic)',
    summary: 'Remove a keyframe by keyframe_id, or by property + time_sec, or every keyframe of a property when time_sec is omitted.',
    side_effect: 'project',
    tags: ['keyframe', 'remove', 'generic', 'animation'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        keyframe_id: s.str('Keyframe id (takes priority over property/time_sec).'),
        property: s.str('Property name.', { pattern: '^[a-z][a-z0-9_]*$' }),
        time_sec: s.num('Clip-local time in seconds of the keyframe to remove.', { min: 0 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      if (!args.keyframe_id && !args.property) throw new VizpexError('INVALID_ARGUMENTS', 'Provide keyframe_id, or property (with optional time_sec).');
      const applied = await applyAndReadback(ctx, [
        {
          op: 'keyframe.remove',
          clip_id: args.clip_id,
          ...(args.keyframe_id ? { keyframe_id: args.keyframe_id } : {}),
          ...(args.property ? { property: args.property } : {}),
          ...(args.time_sec !== undefined ? { time_sec: args.time_sec } : {}),
        },
      ]);
      return appliedResponse(applied, { clip_id: args.clip_id, keyframes: readClipKeyframes(applied.graph, args.clip_id) });
    },
  }),

  tool('vizpex.keyframe.clear', {
    title: 'Clear keyframes (generic)',
    summary: 'Clear every keyframe on a clip, or every keyframe of one property when property is provided.',
    side_effect: 'project',
    tags: ['keyframe', 'clear', 'generic', 'animation'],
    input_schema: obj({ clip_id: CLIP_ID_REQUIRED, property: s.str('Optional property to clear; omit to clear all keyframes.', { pattern: '^[a-z][a-z0-9_]*$' }), expected_revision: EXPECTED_REVISION }, ['clip_id', 'expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'keyframe.clear', clip_id: args.clip_id, ...(args.property ? { property: args.property } : {}) }]);
      return appliedResponse(applied, { clip_id: args.clip_id, cleared_property: args.property ?? 'all', remaining_keyframes: readClipKeyframes(applied.graph, args.clip_id) });
    },
  }),

  tool('vizpex.keyframe.animate_in', {
    title: 'Animate clip property in',
    summary: 'Convenience: keyframe a property from a start value to its target over a duration with easing (for example opacity 0 → 1, scale 0.9 → 1).',
    side_effect: 'project',
    tags: ['keyframe', 'animate', 'entrance', 'easing', 'intro'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        property: s.str('Property to animate.', { pattern: '^[a-z][a-z0-9_]*$' }),
        from_value: s.num('Value at the start of the clip (or at start_sec).'),
        to_value: s.num('Target value reached at start_sec + duration_sec.'),
        start_sec: s.num('Clip-local start time in seconds.', { min: 0, default: 0 }),
        duration_sec: s.num('Animation duration in seconds (> 0).', { exclusiveMin: 0 }),
        interpolation: s.enum('Interpolation mode.', INTERPOLATIONS, { default: 'bezier' }),
        easing: s.enum('Named easing.', EASING_NAMES, { default: 'ease-out' }),
        keep_target: s.bool('Also set the static property to the target value.', { default: true }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'property', 'from_value', 'to_value', 'duration_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const start = args.start_sec ?? 0;
      const end = Number((start + args.duration_sec).toFixed(6));
      const patches: EditorPatch[] = [
        {
          op: 'keyframe.set',
          clip_id: args.clip_id,
          property: args.property,
          time_sec: start,
          value: args.from_value,
          interpolation: (args.interpolation ?? 'bezier') as Interpolation,
          easing: args.easing ?? 'ease-out',
        },
        { op: 'keyframe.set', clip_id: args.clip_id, property: args.property, time_sec: end, value: args.to_value, interpolation: 'linear' },
      ];
      if (args.keep_target !== false) patches.push({ op: 'clip.set_property', clip_id: args.clip_id, property: args.property, value: args.to_value });
      const applied = await applyAndReadback(ctx, patches);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, start_sec: start, end_sec: end, keyframes: readClipKeyframes(applied.graph, args.clip_id, args.property) });
    },
  }),

  tool('vizpex.keyframe.animate_out', {
    title: 'Animate clip property out',
    summary: 'Convenience: keyframe a property to an exit value over the last duration_sec of the clip (for example opacity 1 → 0, scale 1 → 1.08).',
    side_effect: 'project',
    tags: ['keyframe', 'animate', 'exit', 'outro', 'easing'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        property: s.str('Property to animate.', { pattern: '^[a-z][a-z0-9_]*$' }),
        from_value: s.num('Value held before the exit animation starts.'),
        to_value: s.num('Exit value reached at the clip end.'),
        duration_sec: s.num('Exit animation duration measured back from the clip end (> 0).', { exclusiveMin: 0 }),
        interpolation: s.enum('Interpolation mode.', INTERPOLATIONS, { default: 'bezier' }),
        easing: s.enum('Named easing.', EASING_NAMES, { default: 'ease-in' }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'property', 'from_value', 'to_value', 'duration_sec', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { clip } = findClipAnywhere(graph, args.clip_id);
      const dur = clip.end_sec - clip.start_sec;
      if (args.duration_sec > dur + 1e-6) {
        throw new VizpexError('INVALID_DURATION', `Exit animation duration ${args.duration_sec}s exceeds clip duration ${dur.toFixed(3)}s.`);
      }
      const start = Number((dur - args.duration_sec).toFixed(6));
      const applied = await applyAndReadback(ctx, [
        { op: 'keyframe.set', clip_id: args.clip_id, property: args.property, time_sec: start, value: args.from_value, interpolation: (args.interpolation ?? 'bezier') as Interpolation, easing: args.easing ?? 'ease-in' },
        { op: 'keyframe.set', clip_id: args.clip_id, property: args.property, time_sec: Number(dur.toFixed(6)), value: args.to_value, interpolation: 'linear' },
      ]);
      return appliedResponse(applied, { clip_id: args.clip_id, property: args.property, start_sec: start, end_sec: dur, keyframes: readClipKeyframes(applied.graph, args.clip_id, args.property) });
    },
  }),

  tool('vizpex.clip.fit_to_preset', {
    title: 'Fit clip transform to delivery preset',
    summary: 'Position and scale a clip (typically a title or graphic) so its anchor sits inside the active delivery preset safe area and snap it to the safe rect centre.',
    side_effect: 'project',
    tags: ['clip', 'safe area', 'preset', 'layout', 'fit'],
    input_schema: obj(
      {
        clip_id: CLIP_ID_REQUIRED,
        preset: s.str('Delivery preset id or alias (defaults to the configured default preset).'),
        vertical: s.enum('Where to anchor inside the safe area.', ['top', 'center', 'bottom'], { default: 'center' }),
        horizontal: s.enum('Where to anchor horizontally inside the safe area.', ['left', 'center', 'right'], { default: 'center' }),
        expected_revision: EXPECTED_REVISION,
      },
      ['clip_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const { safeRectForPreset } = await import('../../presets/presets.js');
      const { getPreset } = await import('../../presets/presets.js');
      const preset = getPreset(args.preset ?? ctx.config.defaultPreset);
      const rect = safeRectForPreset(preset);
      const x = args.horizontal === 'left' ? rect.x + rect.width * 0.1 : args.horizontal === 'right' ? rect.x + rect.width * 0.9 : rect.x + rect.width / 2;
      const y = args.vertical === 'top' ? rect.y + rect.height * 0.12 : args.vertical === 'bottom' ? rect.y + rect.height * 0.88 : rect.y + rect.height / 2;
      const applied = await applyAndReadback(ctx, [
        { op: 'clip.set_property', clip_id: args.clip_id, property: 'position_x', value: Number(x.toFixed(4)) },
        { op: 'clip.set_property', clip_id: args.clip_id, property: 'position_y', value: Number(y.toFixed(4)) },
      ]);
      return appliedResponse(applied, {
        clip_id: args.clip_id,
        position_x: Number(x.toFixed(4)),
        position_y: Number(y.toFixed(4)),
        safe_rect: rect,
        preset_id: preset.id,
      });
    },
  }),
];

export function buildClipPropertyTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const spec of NUMERIC_CLIP_PROPERTIES) tools.push(...numericPropertyTools(spec));
  for (const spec of KEYFRAME_PROPERTIES) tools.push(...keyframeTools(spec));
  for (const spec of ENUM_CLIP_PROPERTIES) tools.push(...enumPropertyTools(spec));
  tools.push(...clipLifecycleTools);
  return tools;
}

// Referenced so linters keep the helper import for future timeline lookups in this module.
void findClipInSequence;
