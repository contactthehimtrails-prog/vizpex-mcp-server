import type { EditorPatch, PropertyValue, Track } from '../../adapter/types.js';
import { DEFAULT_TRACK_PROPERTIES } from '../../adapter/types.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import { AUDIO_TRACK_PROPERTIES, type TrackStripPropertySpec } from '../matrices.js';
import type { ToolContext, ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse, findTrackAnywhere, sequenceById, trackSummary } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const TRACK_ID = s.str('Audio track id (for example trk_a1).', { minLength: 1 });
const SEQUENCE_ID = s.str('Optional sequence id when track ids are only unique per sequence.');

type AudioPresetId = 'voice' | 'music' | 'sfx' | 'podcast';

const AUDIO_PRESETS: Record<AudioPresetId, { label: string; description: string; values: Array<[string, number]> }> = {
  voice: {
    label: 'Voice / talking head',
    description: 'Broadcast voice chain: 80 Hz high-pass, presence EQ lift, gentle compression, de-essing, light denoise and a -1.5 dB limiter.',
    values: [
      ['highpass_hz', 80],
      ['lowpass_hz', 0],
      ['peq_freq_hz', 2600],
      ['peq_gain_db', 2.5],
      ['peq_q', 1],
      ['deesser', 0.4],
      ['denoise_db', 6],
      ['compressor_threshold_db', -20],
      ['compressor_ratio', 3],
      ['compressor_attack_ms', 8],
      ['compressor_release_ms', 140],
      ['limiter_ceiling_db', -1.5],
      ['stereo_width', 1],
      ['reverb_mix', 0],
      ['exciter', 0.1],
      ['loudness_target_lufs', -14],
    ],
  },
  music: {
    label: 'Music bed',
    description: 'Music bed chain: 30 Hz rumble filter, soft 2:1 glue compression, -1 dB limiter, wide stereo and a -18 LUFS bed loudness target.',
    values: [
      ['highpass_hz', 30],
      ['lowpass_hz', 0],
      ['peq_freq_hz', 1000],
      ['peq_gain_db', 0],
      ['peq_q', 1],
      ['deesser', 0],
      ['denoise_db', 0],
      ['compressor_threshold_db', -16],
      ['compressor_ratio', 2],
      ['compressor_attack_ms', 20],
      ['compressor_release_ms', 180],
      ['limiter_ceiling_db', -1],
      ['duck_amount_db', -9],
      ['duck_attack_ms', 25],
      ['duck_release_ms', 280],
      ['stereo_width', 1.15],
      ['reverb_mix', 0],
      ['exciter', 0],
      ['loudness_target_lufs', -18],
    ],
  },
  sfx: {
    label: 'Sound effects',
    description: 'SFX chain: 40 Hz high-pass to protect headroom, transparent dynamics, -1 dB limiter and full stereo width.',
    values: [
      ['highpass_hz', 40],
      ['lowpass_hz', 0],
      ['peq_gain_db', 0],
      ['deesser', 0],
      ['denoise_db', 0],
      ['compressor_threshold_db', -12],
      ['compressor_ratio', 2],
      ['compressor_attack_ms', 5],
      ['compressor_release_ms', 90],
      ['limiter_ceiling_db', -1],
      ['stereo_width', 1],
      ['reverb_mix', 0],
      ['exciter', 0],
      ['loudness_target_lufs', -16],
    ],
  },
  podcast: {
    label: 'Podcast dialogue',
    description: 'Speech-forward two-host chain: 90 Hz high-pass, warm low-mid cut, firm 3.5:1 compression, 8 dB denoise and a -1.5 dB limiter at -16 LUFS.',
    values: [
      ['highpass_hz', 90],
      ['lowpass_hz', 16000],
      ['peq_freq_hz', 250],
      ['peq_gain_db', -2],
      ['peq_q', 1.2],
      ['deesser', 0.5],
      ['denoise_db', 8],
      ['compressor_threshold_db', -18],
      ['compressor_ratio', 3.5],
      ['compressor_attack_ms', 6],
      ['compressor_release_ms', 160],
      ['limiter_ceiling_db', -1.5],
      ['stereo_width', 1],
      ['reverb_mix', 0],
      ['exciter', 0.05],
      ['loudness_target_lufs', -16],
    ],
  },
};

function numericValue(track: Track, spec: TrackStripPropertySpec): number {
  const raw = track.properties[spec.key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.default;
}

function defaultFor(key: string): number {
  const raw = DEFAULT_TRACK_PROPERTIES[key];
  return typeof raw === 'number' ? raw : 0;
}

async function readAudioTrack(ctx: ToolContext, trackId: string, sequenceId?: string): Promise<{ track: Track; revision: number }> {
  const graph = await ctx.adapter.getProjectGraph();
  const { track } = findTrackAnywhere(graph, trackId, sequenceId);
  if (track.kind !== 'audio') {
    throw new VizpexError('AUDIO_TRACK_REQUIRED', `Track "${track.name}" is a ${track.kind} track; audio chain tools only operate on audio tracks.`, {
      details: { track_id: track.id, kind: track.kind },
    });
  }
  return { track, revision: graph.revision };
}

function clampValue(value: number, spec: { min: number; max: number }): number {
  return Math.min(spec.max, Math.max(spec.min, value));
}

function describeChain(track: Track): Array<{ module: string; active: boolean; summary: string }> {
  const v = (key: string): number => {
    const raw = track.properties[key];
    return typeof raw === 'number' ? raw : defaultFor(key);
  };
  const modules: Array<{ module: string; active: boolean; summary: string }> = [];
  const hp = v('highpass_hz');
  const lp = v('lowpass_hz');
  modules.push({ module: 'highpass', active: hp > 0, summary: hp > 0 ? `High-pass at ${hp} Hz` : 'High-pass off' });
  modules.push({ module: 'lowpass', active: lp > 0, summary: lp > 0 ? `Low-pass at ${lp} Hz` : 'Low-pass off' });
  const eqGain = v('peq_gain_db');
  modules.push({ module: 'parametric_eq', active: eqGain !== 0, summary: `${eqGain >= 0 ? '+' : ''}${eqGain} dB at ${v('peq_freq_hz')} Hz (Q ${v('peq_q')})` });
  const deess = v('deesser');
  modules.push({ module: 'deesser', active: deess > 0, summary: deess > 0 ? `De-esser strength ${Math.round(deess * 100)}%` : 'De-esser off' });
  const denoise = v('denoise_db');
  modules.push({ module: 'denoise', active: denoise > 0, summary: denoise > 0 ? `Noise reduction ${denoise} dB` : 'Denoise off' });
  const ratio = v('compressor_ratio');
  modules.push({
    module: 'compressor',
    active: ratio > 1,
    summary: ratio > 1 ? `${ratio}:1 above ${v('compressor_threshold_db')} dB, attack ${v('compressor_attack_ms')} ms, release ${v('compressor_release_ms')} ms` : 'Compressor bypassed (ratio 1:1)',
  });
  modules.push({ module: 'limiter', active: true, summary: `True-peak ceiling ${v('limiter_ceiling_db')} dBFS` });
  const duck = v('duck_amount_db');
  modules.push({ module: 'ducking', active: duck < 0, summary: duck < 0 ? `${duck} dB duck under dialogue (attack ${v('duck_attack_ms')} ms, release ${v('duck_release_ms')} ms)` : 'Ducking off' });
  const width = v('stereo_width');
  modules.push({ module: 'stereo_width', active: width !== 1, summary: width === 1 ? 'Stereo width unchanged' : `Stereo width ×${width}` });
  const reverb = v('reverb_mix');
  modules.push({ module: 'reverb', active: reverb > 0, summary: reverb > 0 ? `Reverb wet mix ${Math.round(reverb * 100)}%` : 'Reverb off' });
  const delay = v('delay_ms');
  modules.push({ module: 'delay', active: delay > 0, summary: delay > 0 ? `Echo delay ${delay} ms` : 'Delay off' });
  const exciter = v('exciter');
  modules.push({ module: 'exciter', active: exciter > 0, summary: exciter > 0 ? `Exciter ${Math.round(exciter * 100)}%` : 'Exciter off' });
  modules.push({ module: 'loudness_target', active: true, summary: `Track loudness target ${v('loudness_target_lufs')} LUFS` });
  return modules;
}

function buildPropertyTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const spec of AUDIO_TRACK_PROPERTIES) {
    const base = { category: 'audio.chain', tags: ['audio', 'track', 'mix', 'dsp', spec.key], domain: 'audio' } as const;
    tools.push(
      tool(`vizpex.audio.set_${spec.key}`, {
        ...base,
        title: `Set ${spec.label.toLowerCase()}`,
        summary: `Set the audio track ${spec.key} processing value (${spec.unit}, range ${spec.min}..${spec.max}; default ${spec.default}). ${spec.description}`,
        side_effect: 'project',
        input_schema: obj(
          {
            track_id: TRACK_ID,
            value: s.num(`${spec.label} in ${spec.unit}. ${spec.description}`, { min: spec.min, max: spec.max }),
            sequence_id: SEQUENCE_ID,
            expected_revision: EXPECTED_REVISION,
          },
          ['track_id', 'value', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          await readAudioTrack(ctx, args.track_id, args.sequence_id);
          const applied = await applyAndReadback(ctx, [
            { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: spec.key, value: args.value },
          ]);
          const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
          return appliedResponse(applied, { track_id: track.id, property: spec.key, value: track.properties[spec.key] ?? null, unit: spec.unit, default: spec.default });
        },
      }),
      tool(`vizpex.audio.nudge_${spec.key}`, {
        ...base,
        title: `Nudge ${spec.label.toLowerCase()}`,
        summary: `Add delta to the audio track ${spec.key} value and clamp it to ${spec.min}..${spec.max} ${spec.unit}. ${spec.description}`,
        side_effect: 'project',
        input_schema: obj(
          {
            track_id: TRACK_ID,
            delta: s.num(`Amount to add to ${spec.key} (${spec.unit}); negative values decrease it.`),
            sequence_id: SEQUENCE_ID,
            expected_revision: EXPECTED_REVISION,
          },
          ['track_id', 'delta', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          const { track } = await readAudioTrack(ctx, args.track_id, args.sequence_id);
          const before = numericValue(track, spec);
          const next = Number(clampValue(before + args.delta, spec).toFixed(6));
          const applied = await applyAndReadback(ctx, [
            { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: spec.key, value: next },
          ]);
          const updated = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id).track;
          return appliedResponse(applied, { track_id: updated.id, property: spec.key, previous: before, delta: args.delta, value: updated.properties[spec.key] ?? next, clamped: next !== Number((before + args.delta).toFixed(6)), unit: spec.unit });
        },
      }),
      tool(`vizpex.audio.reset_${spec.key}`, {
        ...base,
        title: `Reset ${spec.label.toLowerCase()}`,
        summary: `Reset the audio track ${spec.key} value to its default (${spec.default} ${spec.unit}).`,
        side_effect: 'project',
        input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
        handler: async (args, ctx) => {
          await readAudioTrack(ctx, args.track_id, args.sequence_id);
          const applied = await applyAndReadback(ctx, [
            { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: spec.key, value: spec.default },
          ]);
          const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
          return appliedResponse(applied, { track_id: track.id, property: spec.key, reset: true, value: track.properties[spec.key] ?? spec.default, default: spec.default });
        },
      }),
    );
  }
  return tools;
}

function makePresetPatches(trackId: string, sequenceId: string | undefined, presetId: AudioPresetId): EditorPatch[] {
  return AUDIO_PRESETS[presetId].values.map(
    ([key, value]): EditorPatch => ({ op: 'track.set_property', track_id: trackId, ...(sequenceId ? { sequence_id: sequenceId } : {}), property: key, value }),
  );
}

const extraTools: ToolDefinition[] = [
  tool('vizpex.audio.list_tracks', {
    title: 'List audio tracks',
    summary: 'List every audio track in a sequence with gain, pan, mute state, clip count and DSP property values.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'audio.inspect',
    domain: 'audio',
    tags: ['audio', 'track', 'list', 'read', 'mix'],
    input_schema: obj({ sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const tracks = seq.tracks
        .filter((t) => t.kind === 'audio')
        .sort((a, b) => a.index - b.index)
        .map((track) => ({ ...trackSummary(track), chain: describeChain(track), clip_ids: track.clips.map((c) => c.id) }));
      return { ok: true, revision: graph.revision, sequence_id: seq.id, count: tracks.length, tracks };
    },
  }),

  tool('vizpex.audio.get_chain', {
    title: 'Describe audio processing chain',
    summary: 'Describe the active DSP modules on an audio track (filters, EQ, de-esser, denoise, compressor, limiter, ducking, stereo width, reverb, delay, exciter, loudness target).',
    profile: 'readonly',
    side_effect: 'none',
    category: 'audio.inspect',
    domain: 'audio',
    tags: ['audio', 'chain', 'dsp', 'inspect', 'read'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID }, ['track_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const { track } = findTrackAnywhere(graph, args.track_id, args.sequence_id);
      if (track.kind !== 'audio') throw new VizpexError('AUDIO_TRACK_REQUIRED', `Track "${track.name}" is not an audio track.`);
      const modules = describeChain(track);
      return {
        ok: true,
        revision: graph.revision,
        track_id: track.id,
        track_name: track.name,
        gain_db: track.gain_db,
        pan: track.pan,
        muted: track.muted,
        active_modules: modules.filter((m) => m.active).map((m) => m.module),
        modules,
        properties: track.properties,
      };
    },
  }),

  tool('vizpex.audio.apply_voice_preset', {
    title: 'Apply voice / talking-head chain',
    summary: `Apply the tuned voice preset to an audio track: ${AUDIO_PRESETS.voice.description}`,
    side_effect: 'project',
    category: 'audio.preset',
    domain: 'audio',
    tags: ['audio', 'preset', 'voice', 'dialogue', 'podcast', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, makePresetPatches(args.track_id, args.sequence_id, 'voice'));
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, preset: 'voice', applied_values: Object.fromEntries(AUDIO_PRESETS.voice.values), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.apply_music_preset', {
    title: 'Apply music bed chain',
    summary: `Apply the music bed preset to an audio track: ${AUDIO_PRESETS.music.description}`,
    side_effect: 'project',
    category: 'audio.preset',
    domain: 'audio',
    tags: ['audio', 'preset', 'music', 'bed', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, makePresetPatches(args.track_id, args.sequence_id, 'music'));
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, preset: 'music', applied_values: Object.fromEntries(AUDIO_PRESETS.music.values), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.apply_sfx_preset', {
    title: 'Apply sound-effects chain',
    summary: `Apply the SFX preset to an audio track: ${AUDIO_PRESETS.sfx.description}`,
    side_effect: 'project',
    category: 'audio.preset',
    domain: 'audio',
    tags: ['audio', 'preset', 'sfx', 'effects', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, makePresetPatches(args.track_id, args.sequence_id, 'sfx'));
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, preset: 'sfx', applied_values: Object.fromEntries(AUDIO_PRESETS.sfx.values), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.apply_podcast_preset', {
    title: 'Apply podcast dialogue chain',
    summary: `Apply the podcast dialogue preset to an audio track: ${AUDIO_PRESETS.podcast.description}`,
    side_effect: 'project',
    category: 'audio.preset',
    domain: 'audio',
    tags: ['audio', 'preset', 'podcast', 'dialogue', 'interview', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, makePresetPatches(args.track_id, args.sequence_id, 'podcast'));
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, preset: 'podcast', applied_values: Object.fromEntries(AUDIO_PRESETS.podcast.values), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.apply_preset', {
    title: 'Apply audio chain preset (by name)',
    summary: 'Apply a named audio chain preset (voice, music, sfx or podcast) to an audio track in one atomic patch.',
    side_effect: 'project',
    category: 'audio.preset',
    domain: 'audio',
    tags: ['audio', 'preset', 'voice', 'music', 'sfx', 'podcast', 'mix'],
    input_schema: obj(
      { track_id: TRACK_ID, preset: s.enum('Chain preset to apply.', ['voice', 'music', 'sfx', 'podcast']), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION },
      ['track_id', 'preset', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const presetId = args.preset as AudioPresetId;
      const applied = await applyAndReadback(ctx, makePresetPatches(args.track_id, args.sequence_id, presetId));
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, preset: presetId, applied_values: Object.fromEntries(AUDIO_PRESETS[presetId].values), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.reset_chain', {
    title: 'Reset audio processing chain',
    summary: 'Reset every audio track DSP property (filters, EQ, dynamics, ducking, width, reverb, delay, exciter, loudness target) to its default in one patch.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'reset', 'chain', 'mix', 'dsp'],
    input_schema: obj({ track_id: TRACK_ID, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const patches = AUDIO_TRACK_PROPERTIES.map(
        (spec): EditorPatch => ({ op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: spec.key, value: spec.default }),
      );
      const applied = await applyAndReadback(ctx, patches);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, reset_properties: AUDIO_TRACK_PROPERTIES.map((p) => p.key), chain: describeChain(track) });
    },
  }),

  tool('vizpex.audio.set_filter', {
    title: 'Set high-pass and low-pass filters',
    summary: 'Set the high-pass and/or low-pass cutoff on an audio track (0 disables a filter).',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'filter', 'highpass', 'lowpass', 'cleanup'],
    input_schema: obj(
      {
        track_id: TRACK_ID,
        highpass_hz: s.num('High-pass cutoff in Hz (0 = off; 80 Hz for voice).', { min: 0, max: 2000 }),
        lowpass_hz: s.num('Low-pass cutoff in Hz (0 = off).', { min: 0, max: 24000 }),
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['track_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      if (args.highpass_hz === undefined && args.lowpass_hz === undefined) throw new VizpexError('INVALID_ARGUMENTS', 'Provide highpass_hz and/or lowpass_hz.');
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const patches: EditorPatch[] = [];
      if (args.highpass_hz !== undefined) patches.push({ op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'highpass_hz', value: args.highpass_hz });
      if (args.lowpass_hz !== undefined) patches.push({ op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'lowpass_hz', value: args.lowpass_hz });
      const applied = await applyAndReadback(ctx, patches);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, highpass_hz: track.properties.highpass_hz ?? 0, lowpass_hz: track.properties.lowpass_hz ?? 0 });
    },
  }),

  tool('vizpex.audio.set_eq', {
    title: 'Set parametric EQ band',
    summary: 'Configure the single parametric EQ band (frequency, gain and Q) on an audio track in one patch.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'eq', 'equalizer', 'tone', 'voice'],
    input_schema: obj(
      {
        track_id: TRACK_ID,
        freq_hz: s.num('Band centre frequency in Hz.', { min: 20, max: 20000 }),
        gain_db: s.num('Band gain in dB.', { min: -24, max: 24 }),
        q: s.num('Quality factor (band width).', { min: 0.1, max: 20 }),
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['track_id', 'freq_hz', 'gain_db', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const patches: EditorPatch[] = [
        { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'peq_freq_hz', value: args.freq_hz },
        { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'peq_gain_db', value: args.gain_db },
      ];
      if (args.q !== undefined) patches.push({ op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'peq_q', value: args.q });
      const applied = await applyAndReadback(ctx, patches);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, eq: { freq_hz: track.properties.peq_freq_hz, gain_db: track.properties.peq_gain_db, q: track.properties.peq_q } });
    },
  }),

  tool('vizpex.audio.set_compressor', {
    title: 'Set compressor',
    summary: 'Configure threshold, ratio, attack and release of the audio track compressor in one patch.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'compressor', 'dynamics', 'voice', 'mix'],
    input_schema: obj(
      {
        track_id: TRACK_ID,
        threshold_db: s.num('Compressor threshold in dB.', { min: -60, max: 0 }),
        ratio: s.num('Compression ratio (1 = bypass).', { min: 1, max: 20 }),
        attack_ms: s.num('Attack time in milliseconds.', { min: 0.1, max: 200 }),
        release_ms: s.num('Release time in milliseconds.', { min: 10, max: 2000 }),
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['track_id', 'threshold_db', 'ratio', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const entries: Array<[string, number | undefined]> = [
        ['compressor_threshold_db', args.threshold_db],
        ['compressor_ratio', args.ratio],
        ['compressor_attack_ms', args.attack_ms],
        ['compressor_release_ms', args.release_ms],
      ];
      const patches: EditorPatch[] = entries
        .filter((entry): entry is [string, number] => entry[1] !== undefined)
        .map(([property, value]): EditorPatch => ({ op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property, value }));
      const applied = await applyAndReadback(ctx, patches);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, {
        track_id: track.id,
        compressor: {
          threshold_db: track.properties.compressor_threshold_db,
          ratio: track.properties.compressor_ratio,
          attack_ms: track.properties.compressor_attack_ms,
          release_ms: track.properties.compressor_release_ms,
        },
      });
    },
  }),

  tool('vizpex.audio.set_denoise', {
    title: 'Set noise reduction amount',
    summary: 'Set broadband noise-reduction depth (dB, 0 = off) on an audio track.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'denoise', 'noise', 'cleanup', 'voice'],
    input_schema: obj({ track_id: TRACK_ID, amount_db: s.num('Noise reduction in dB (0 = off).', { min: 0, max: 24 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'amount_db', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'denoise_db', value: args.amount_db },
      ]);
      return appliedResponse(applied, { track_id: args.track_id, denoise_db: args.amount_db });
    },
  }),

  tool('vizpex.audio.set_limiter', {
    title: 'Set limiter ceiling',
    summary: 'Set the true-peak limiter ceiling (dBFS) for an audio track.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'limiter', 'true peak', 'headroom', 'master'],
    input_schema: obj({ track_id: TRACK_ID, ceiling_db: s.num('Limiter ceiling in dBFS.', { min: -12, max: 0 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'ceiling_db', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'limiter_ceiling_db', value: args.ceiling_db },
      ]);
      return appliedResponse(applied, { track_id: args.track_id, limiter_ceiling_db: args.ceiling_db });
    },
  }),

  tool('vizpex.audio.set_loudness_target', {
    title: 'Set track loudness target',
    summary: 'Set the integrated loudness target (LUFS) used when the host mixes this audio track.',
    side_effect: 'project',
    category: 'audio.chain',
    domain: 'audio',
    tags: ['audio', 'loudness', 'lufs', 'target', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, target_lufs: s.num('Loudness target in LUFS.', { min: -32, max: -8 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'target_lufs', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.set_property', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'loudness_target_lufs', value: args.target_lufs },
      ]);
      return appliedResponse(applied, { track_id: args.track_id, loudness_target_lufs: args.target_lufs });
    },
  }),

  tool('vizpex.audio.duck_music_under_dialogue', {
    title: 'Duck music under dialogue',
    summary: 'Configure a music track to duck under a dialogue track: sets duck amount, attack and release on the music track in one patch. Rendering hosts apply the ducking envelope at mixdown.',
    side_effect: 'project',
    category: 'audio.mix',
    domain: 'audio',
    tags: ['audio', 'ducking', 'sidechain', 'music', 'dialogue', 'mix'],
    input_schema: obj(
      {
        music_track_id: s.str('Audio track carrying the music bed.', { minLength: 1 }),
        dialogue_track_id: s.str('Audio track carrying the dialogue (used for validation and reporting).', { minLength: 1 }),
        duck_amount_db: s.num('Gain reduction in dB applied to the music under dialogue.', { min: -40, max: 0, default: -9 }),
        attack_ms: s.num('Ducking attack in milliseconds.', { min: 1, max: 500, default: 25 }),
        release_ms: s.num('Ducking release in milliseconds.', { min: 10, max: 3000, default: 280 }),
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['music_track_id', 'dialogue_track_id', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.music_track_id, args.sequence_id);
      await readAudioTrack(ctx, args.dialogue_track_id, args.sequence_id);
      if (args.music_track_id === args.dialogue_track_id) throw new VizpexError('INVALID_ARGUMENTS', 'music_track_id and dialogue_track_id must be different tracks.');
      const duck = args.duck_amount_db ?? -9;
      const attack = args.attack_ms ?? 25;
      const release = args.release_ms ?? 280;
      const applied = await applyAndReadback(ctx, [
        { op: 'track.set_property', track_id: args.music_track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'duck_amount_db', value: duck },
        { op: 'track.set_property', track_id: args.music_track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'duck_attack_ms', value: attack },
        { op: 'track.set_property', track_id: args.music_track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), property: 'duck_release_ms', value: release },
      ]);
      const { track } = findTrackAnywhere(applied.graph, args.music_track_id, args.sequence_id);
      return appliedResponse(applied, {
        music_track_id: args.music_track_id,
        dialogue_track_id: args.dialogue_track_id,
        ducking: { amount_db: duck, attack_ms: attack, release_ms: release },
        chain: describeChain(track),
      });
    },
  }),

  tool('vizpex.audio.set_gain', {
    title: 'Set audio track gain',
    summary: 'Set the output gain (dB) of an audio track.',
    side_effect: 'project',
    category: 'audio.mix',
    domain: 'audio',
    tags: ['audio', 'track', 'gain', 'volume', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, gain_db: s.num('Track gain in dB.', { min: -60, max: 24 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'gain_db', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { gain_db: args.gain_db } },
      ]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, gain_db: track.gain_db });
    },
  }),

  tool('vizpex.audio.set_pan', {
    title: 'Set audio track pan',
    summary: 'Set stereo pan (-1 hard left .. 0 centre .. +1 hard right) of an audio track.',
    side_effect: 'project',
    category: 'audio.mix',
    domain: 'audio',
    tags: ['audio', 'track', 'pan', 'balance', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, pan: s.num('Stereo pan (-1..+1).', { min: -1, max: 1 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'pan', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { pan: args.pan } },
      ]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, pan: track.pan });
    },
  }),

  tool('vizpex.audio.set_muted', {
    title: 'Mute or unmute audio track',
    summary: 'Toggle the mute flag of an audio track without deleting its clips.',
    side_effect: 'project',
    category: 'audio.mix',
    domain: 'audio',
    tags: ['audio', 'track', 'mute', 'unmute', 'mix'],
    input_schema: obj({ track_id: TRACK_ID, muted: s.bool('True to mute, false to unmute.'), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['track_id', 'muted', 'expected_revision']),
    handler: async (args, ctx) => {
      await readAudioTrack(ctx, args.track_id, args.sequence_id);
      const applied = await applyAndReadback(ctx, [
        { op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { muted: args.muted } },
      ]);
      const { track } = findTrackAndReport(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track_id: track.id, muted: track.muted });
    },
  }),

  tool('vizpex.audio.mix_summary', {
    title: 'Summarize audio mix',
    summary: 'Report every audio track with gain, pan, mute state, clip coverage and the loudness target, plus the highest track loudness target for delivery planning.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'audio.inspect',
    domain: 'audio',
    tags: ['audio', 'mix', 'summary', 'loudness', 'tracks', 'read'],
    input_schema: obj({ sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const audioTracks = seq.tracks.filter((t) => t.kind === 'audio').sort((a, b) => a.index - b.index);
      const rows = audioTracks.map((track) => {
        const target = track.properties.loudness_target_lufs;
        let covered = 0;
        for (const clip of track.clips) covered += clip.end_sec - clip.start_sec;
        return {
          track_id: track.id,
          name: track.name,
          gain_db: track.gain_db,
          pan: track.pan,
          muted: track.muted,
          clip_count: track.clips.length,
          covered_sec: Number(covered.toFixed(3)),
          loudness_target_lufs: typeof target === 'number' ? target : -14,
          ducking_amount_db: typeof track.properties.duck_amount_db === 'number' ? track.properties.duck_amount_db : -6,
          compressor_ratio: typeof track.properties.compressor_ratio === 'number' ? track.properties.compressor_ratio : 2,
          limiter_ceiling_db: typeof track.properties.limiter_ceiling_db === 'number' ? track.properties.limiter_ceiling_db : -1,
        };
      });
      const audible = rows.filter((r) => !r.muted);
      return {
        ok: true,
        revision: graph.revision,
        sequence_id: seq.id,
        duration_sec: seq.duration_sec,
        audio_track_count: rows.length,
        tracks: rows,
        loudest_target_lufs: audible.length > 0 ? Math.max(...audible.map((r) => r.loudness_target_lufs)) : null,
        quietest_target_lufs: audible.length > 0 ? Math.min(...audible.map((r) => r.loudness_target_lufs)) : null,
        muted_tracks: rows.filter((r) => r.muted).map((r) => r.track_id),
      };
    },
  }),
];

function findTrackAndReport(graph: Parameters<typeof findTrackAnywhere>[0], trackId: string, sequenceId?: string): { track: Track } {
  return findTrackAnywhere(graph, trackId, sequenceId);
}

export function buildAudioTools(): ToolDefinition[] {
  return [...buildPropertyTools(), ...extraTools];
}

/** Value re-export used by tests to assert property coverage. */
export const AUDIO_CHAIN_KEYS = AUDIO_TRACK_PROPERTIES.map((p) => p.key);

// Keep PropertyValue imported for declaration emit compatibility of handler args.
export type _AudioPatchValue = PropertyValue;
