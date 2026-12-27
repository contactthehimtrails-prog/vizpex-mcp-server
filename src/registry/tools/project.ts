import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolDefinition } from '../types.js';
import {
  applyAndReadback,
  appliedResponse,
  clipSummary,
  findTrackAnywhere,
  lastTargetId,
  sequenceById,
  sequenceSummary,
  summarizeReadback,
  trackSummary,
} from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';
import type { TrackKind } from '../../adapter/types.js';

const nullableNumber = (description: string) => s.any(description, [{ type: 'number', description }, { type: 'null', description: 'Null clears the value.' }]);

export const projectTools: ToolDefinition[] = [
  // ── project ───────────────────────────────────────────────────────────────
  tool('vizpex.project.get_graph', {
    title: 'Get full project graph',
    summary: 'Return the complete project graph: settings, sequences, tracks, clips, captions and caption style at the current revision.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['project', 'graph', 'state', 'read'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: graph.revision, project_id: graph.project_id, graph, readback: summarizeReadback(graph) };
    },
  }),

  tool('vizpex.project.get_revision', {
    title: 'Get current revision',
    summary: 'Return the current project revision and last-updated timestamp. Use this value as expected_revision for mutations.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['revision', 'optimistic concurrency', 'read'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: graph.revision, project_id: graph.project_id, updated_at: graph.updated_at };
    },
  }),

  tool('vizpex.project.get_settings', {
    title: 'Get project settings',
    summary: 'Return project-level canvas, frame rate, sample rate and colour settings.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['project', 'settings', 'read'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: graph.revision, name: graph.name, settings: graph.settings };
    },
  }),

  tool('vizpex.project.update_settings', {
    title: 'Update project settings',
    summary: 'Update canvas size, frame rate, sample rate, channel count, colour space or audio targets for the whole project.',
    side_effect: 'project',
    tags: ['project', 'settings', 'canvas', 'fps', 'audio'],
    input_schema: obj({
      width: s.int('Canvas width in pixels.', { min: 16, max: 16384 }),
      height: s.int('Canvas height in pixels.', { min: 16, max: 16384 }),
      fps: s.num('Project frame rate.', { min: 1, max: 240 }),
      sample_rate: s.int('Audio sample rate in Hz.', { min: 8000, max: 192000 }),
      channels: s.int('Audio channel count.', { min: 1, max: 16 }),
      color_space: s.str('Colour space label (bt709, bt2020, srgb, ...).', { minLength: 1, maxLength: 32 }),
      audio_target_lufs: s.num('Target integrated loudness in LUFS.', { min: -40, max: 0 }),
      audio_true_peak_db: s.num('Target true peak in dBTP.', { min: -10, max: 0 }),
    }),
    handler: async (args, ctx) => {
      const changes: Record<string, unknown> = {};
      for (const key of ['width', 'height', 'fps', 'sample_rate', 'channels', 'color_space', 'audio_target_lufs', 'audio_true_peak_db'] as const) {
        if (args[key] !== undefined) changes[key] = args[key];
      }
      if (Object.keys(changes).length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide at least one setting to update.');
      const applied = await applyAndReadback(ctx, [{ op: 'project.update_settings', changes: changes as never }]);
      return appliedResponse(applied, { updated: Object.keys(changes), settings: applied.graph.settings });
    },
  }),

  tool('vizpex.project.list_sequences', {
    title: 'List sequences',
    summary: 'List every sequence in the project with clip, track, marker and caption counts, flagging the active sequence.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['project', 'sequences', 'read'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const sequences = graph.sequences.map((seq) => sequenceSummary(seq, graph.active_sequence_id));
      return { ok: true, revision: graph.revision, active_sequence_id: graph.active_sequence_id, count: sequences.length, sequences };
    },
  }),

  tool('vizpex.project.get_sequence', {
    title: 'Get sequence detail',
    summary: 'Return one sequence (default: active) with its tracks, clip summaries, markers, transitions and caption cue count.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['project', 'sequence', 'read'],
    input_schema: obj({
      sequence_id: s.str('Sequence id. Defaults to the active sequence.'),
      include_clips: s.bool('Include clip summaries per track.', { default: true }),
    }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const captionTrack = graph.caption_tracks.find((track) => track.sequence_id === seq.id);
      return {
        ok: true,
        revision: graph.revision,
        sequence: sequenceSummary(seq, graph.active_sequence_id),
        tracks: seq.tracks.map((track) => ({
          ...trackSummary(track),
          ...(args.include_clips !== false ? { clips: track.clips.map((clip) => clipSummary(clip, track)) } : {}),
        })),
        markers: seq.markers,
        transitions: seq.transitions,
        caption_summary: captionTrack ? { id: captionTrack.id, name: captionTrack.name, language: captionTrack.language, cue_count: captionTrack.cues.length } : null,
      };
    },
  }),

  tool('vizpex.project.list_clips', {
    title: 'List clips',
    summary: 'List clips across the project with optional filters by sequence, track, media kind or name substring.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['project', 'clips', 'read', 'search'],
    input_schema: obj({
      sequence_id: s.str('Limit to one sequence (default: all sequences).'),
      track_id: s.str('Limit to one track.'),
      media_kind: s.enum('Limit to a media kind.', ['video', 'audio', 'image', 'title', 'graphic', 'generated']),
      name_contains: s.str('Case-insensitive substring match on clip name.'),
      limit: s.int('Maximum clips to return.', { min: 1, max: 500, default: 100 }),
    }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const needle = typeof args.name_contains === 'string' ? args.name_contains.toLowerCase() : null;
      const clips: Array<Record<string, unknown>> = [];
      let matched = 0;
      for (const seq of graph.sequences) {
        if (args.sequence_id && seq.id !== args.sequence_id) continue;
        for (const track of seq.tracks) {
          if (args.track_id && track.id !== args.track_id) continue;
          for (const clip of track.clips) {
            if (args.media_kind && clip.media_kind !== args.media_kind) continue;
            if (needle && !clip.name.toLowerCase().includes(needle)) continue;
            matched += 1;
            if (clips.length < args.limit) clips.push({ sequence_id: seq.id, ...clipSummary(clip, track) });
          }
        }
      }
      return { ok: true, revision: graph.revision, total: matched, returned: clips.length, clips };
    },
  }),

  // ── sequence ──────────────────────────────────────────────────────────────
  tool('vizpex.sequence.create', {
    title: 'Create sequence',
    summary: 'Create a new sequence (with default G1/V1/A1 tracks) and make it the active sequence.',
    side_effect: 'project',
    tags: ['sequence', 'create', 'timeline'],
    input_schema: obj(
      {
        name: s.str('Sequence name.', { minLength: 1, maxLength: 80 }),
        width: s.int('Sequence width in pixels (defaults to project width).', { min: 16, max: 16384 }),
        height: s.int('Sequence height in pixels (defaults to project height).', { min: 16, max: 16384 }),
        fps: s.num('Sequence frame rate (defaults to project fps).', { min: 1, max: 240 }),
      },
      ['name'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        {
          op: 'sequence.create',
          name: args.name,
          ...(args.width !== undefined ? { width: args.width } : {}),
          ...(args.height !== undefined ? { height: args.height } : {}),
          ...(args.fps !== undefined ? { fps: args.fps } : {}),
        },
      ]);
      const sequenceId = lastTargetId(applied);
      const seq = applied.graph.sequences.find((item) => item.id === sequenceId);
      return appliedResponse(applied, { sequence_id: sequenceId, sequence: seq ? sequenceSummary(seq, applied.graph.active_sequence_id) : null });
    },
  }),

  tool('vizpex.sequence.update', {
    title: 'Update sequence',
    summary: 'Rename a sequence or change its width, height or frame rate.',
    side_effect: 'project',
    tags: ['sequence', 'update', 'rename'],
    input_schema: obj({
      sequence_id: s.str('Sequence id (defaults to active).'),
      name: s.str('New sequence name.', { minLength: 1, maxLength: 80 }),
      width: s.int('New width in pixels.', { min: 16, max: 16384 }),
      height: s.int('New height in pixels.', { min: 16, max: 16384 }),
      fps: s.num('New frame rate.', { min: 1, max: 240 }),
    }),
    handler: async (args, ctx) => {
      const changes: Record<string, unknown> = {};
      for (const key of ['name', 'width', 'height', 'fps'] as const) if (args[key] !== undefined) changes[key] = args[key];
      if (Object.keys(changes).length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide at least one of name, width, height, or fps.');
      const applied = await applyAndReadback(ctx, [{ op: 'sequence.update', ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: changes as never }]);
      const target = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { sequence: sequenceSummary(target, applied.graph.active_sequence_id) });
    },
  }),

  tool('vizpex.sequence.activate', {
    title: 'Activate sequence',
    summary: 'Switch the active sequence used by tools that default to the active timeline.',
    side_effect: 'project',
    tags: ['sequence', 'activate', 'switch'],
    input_schema: obj({ sequence_id: s.str('Sequence id to activate.') }, ['sequence_id']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'sequence.activate', sequence_id: args.sequence_id }]);
      return appliedResponse(applied, { active_sequence_id: args.sequence_id });
    },
  }),

  tool('vizpex.sequence.duplicate', {
    title: 'Duplicate sequence as backup',
    summary: 'Clone a sequence (tracks, clips, keyframes, markers, captions) as a backup before risky edits; the backup records which sequence it came from.',
    side_effect: 'project',
    tags: ['sequence', 'backup', 'duplicate', 'safety'],
    input_schema: obj({
      sequence_id: s.str('Source sequence id (defaults to active).'),
      name: s.str('Backup sequence name (defaults to "<name> _backup").', { maxLength: 80 }),
    }),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        { op: 'sequence.duplicate', ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), ...(args.name ? { name: args.name } : {}) },
      ]);
      const backupId = lastTargetId(applied);
      const backup = applied.graph.sequences.find((item) => item.id === backupId);
      const source = applied.graph.sequences.find((item) => item.id === args.sequence_id) ?? applied.graph.sequences.find((item) => item.id === applied.graph.active_sequence_id);
      return appliedResponse(applied, {
        backup_sequence_id: backupId,
        backup_of: backup?.backup_of ?? source?.id ?? null,
        backup: backup ? sequenceSummary(backup, applied.graph.active_sequence_id) : null,
      });
    },
  }),

  tool('vizpex.sequence.set_in_out', {
    title: 'Set sequence in/out points',
    summary: 'Set or clear the sequence in-point and out-point (seconds) used for preview and export ranges.',
    side_effect: 'project',
    tags: ['sequence', 'in point', 'out point', 'range'],
    input_schema: obj({
      sequence_id: s.str('Sequence id (defaults to active).'),
      in_point_sec: nullableNumber('In point in seconds, or null to clear.'),
      out_point_sec: nullableNumber('Out point in seconds, or null to clear.'),
    }),
    handler: async (args, ctx) => {
      if (args.in_point_sec === undefined && args.out_point_sec === undefined) throw new VizpexError('INVALID_ARGUMENTS', 'Provide in_point_sec and/or out_point_sec (use null to clear).');
      const applied = await applyAndReadback(ctx, [
        {
          op: 'sequence.set_in_out',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.in_point_sec !== undefined ? { in_point_sec: args.in_point_sec } : {}),
          ...(args.out_point_sec !== undefined ? { out_point_sec: args.out_point_sec } : {}),
        },
      ]);
      const target = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { in_point_sec: target.in_point_sec, out_point_sec: target.out_point_sec });
    },
  }),

  tool('vizpex.sequence.delete', {
    title: 'Delete sequence',
    summary: 'Delete a sequence and its caption track. Admin profile only; the last remaining sequence cannot be deleted.',
    profile: 'admin',
    side_effect: 'project',
    tags: ['sequence', 'delete', 'admin', 'destructive'],
    input_schema: obj({ sequence_id: s.str('Sequence id to delete.') }, ['sequence_id']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'sequence.delete', sequence_id: args.sequence_id }]);
      return appliedResponse(applied, { deleted_sequence_id: args.sequence_id, active_sequence_id: applied.graph.active_sequence_id });
    },
  }),

  // ── track ─────────────────────────────────────────────────────────────────
  tool('vizpex.track.add', {
    title: 'Add track',
    summary: 'Add an empty video, audio, graphic or caption-kind track to a sequence.',
    side_effect: 'project',
    tags: ['track', 'add', 'timeline'],
    input_schema: obj(
      {
        sequence_id: s.str('Sequence id (defaults to active).'),
        name: s.str('Track name (1-64 characters).', { minLength: 1, maxLength: 64 }),
        kind: s.enum('Track kind.', ['video', 'audio', 'graphic', 'caption']),
        index: s.int('Stack index; tracks at or above this index shift up.', { min: 0, max: 100 }),
      },
      ['name', 'kind'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        { op: 'track.add', ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), name: args.name, kind: args.kind as TrackKind, ...(args.index !== undefined ? { index: args.index } : {}) },
      ]);
      const trackId = lastTargetId(applied);
      const seq = applied.graph.sequences.find((item) => item.tracks.some((track) => track.id === trackId));
      const track = seq?.tracks.find((item) => item.id === trackId);
      return appliedResponse(applied, { track_id: trackId, track: track ? trackSummary(track) : null, sequence_id: seq?.id ?? null });
    },
  }),

  tool('vizpex.track.update', {
    title: 'Update track',
    summary: 'Update a track name, stack index, lock, mute, hidden, gain or pan in one patch.',
    side_effect: 'project',
    tags: ['track', 'update', 'lock', 'mute', 'gain'],
    input_schema: obj(
      {
        track_id: s.str('Track id.'),
        sequence_id: s.str('Optional sequence id to disambiguate the track lookup.'),
        name: s.str('New track name.', { minLength: 1, maxLength: 64 }),
        locked: s.bool('Lock the track against clip edits.'),
        muted: s.bool('Mute track output.'),
        hidden: s.bool('Hide video/graphic track output.'),
        gain_db: s.num('Track output gain in dB.', { min: -60, max: 24 }),
        pan: s.num('Track stereo pan (-1 left .. +1 right).', { min: -1, max: 1 }),
        index: s.int('New stack index.', { min: 0, max: 100 }),
      },
      ['track_id'],
    ),
    handler: async (args, ctx) => {
      const changes: Record<string, unknown> = {};
      for (const key of ['name', 'locked', 'muted', 'hidden', 'gain_db', 'pan', 'index'] as const) if (args[key] !== undefined) changes[key] = args[key];
      if (Object.keys(changes).length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide at least one track field to update.');
      const applied = await applyAndReadback(ctx, [{ op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: changes as never }]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track: trackSummary(track) });
    },
  }),

  tool('vizpex.track.set_locked', {
    title: 'Lock or unlock track',
    summary: 'Lock or unlock a track. Clips on locked tracks cannot be edited, moved or removed.',
    side_effect: 'project',
    tags: ['track', 'lock', 'protect'],
    input_schema: obj({ track_id: s.str('Track id.'), locked: s.bool('True to lock, false to unlock.'), sequence_id: s.str('Optional sequence id.') }, ['track_id', 'locked']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { locked: args.locked } }]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track: trackSummary(track) });
    },
  }),

  tool('vizpex.track.set_muted', {
    title: 'Mute or unmute track',
    summary: 'Mute or unmute a track.',
    side_effect: 'project',
    tags: ['track', 'mute', 'audio'],
    input_schema: obj({ track_id: s.str('Track id.'), muted: s.bool('True to mute, false to unmute.'), sequence_id: s.str('Optional sequence id.') }, ['track_id', 'muted']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { muted: args.muted } }]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track: trackSummary(track) });
    },
  }),

  tool('vizpex.track.set_hidden', {
    title: 'Hide or show track',
    summary: 'Hide or show a video or graphic track.',
    side_effect: 'project',
    tags: ['track', 'hidden', 'visibility'],
    input_schema: obj({ track_id: s.str('Track id.'), hidden: s.bool('True to hide, false to show.'), sequence_id: s.str('Optional sequence id.') }, ['track_id', 'hidden']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: { hidden: args.hidden } }]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track: trackSummary(track) });
    },
  }),

  tool('vizpex.track.set_level', {
    title: 'Set track gain and pan',
    summary: 'Set the output gain (dB) and stereo pan of a track.',
    side_effect: 'project',
    tags: ['track', 'gain', 'pan', 'audio', 'mix'],
    input_schema: obj(
      {
        track_id: s.str('Track id.'),
        sequence_id: s.str('Optional sequence id.'),
        gain_db: s.num('Gain in dB.', { min: -60, max: 24 }),
        pan: s.num('Stereo pan (-1 left .. +1 right).', { min: -1, max: 1 }),
      },
      ['track_id'],
    ),
    handler: async (args, ctx) => {
      const changes: Record<string, unknown> = {};
      if (args.gain_db !== undefined) changes.gain_db = args.gain_db;
      if (args.pan !== undefined) changes.pan = args.pan;
      if (Object.keys(changes).length === 0) throw new VizpexError('INVALID_ARGUMENTS', 'Provide gain_db and/or pan.');
      const applied = await applyAndReadback(ctx, [{ op: 'track.update', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), changes: changes as never }]);
      const { track } = findTrackAnywhere(applied.graph, args.track_id, args.sequence_id);
      return appliedResponse(applied, { track: trackSummary(track) });
    },
  }),

  tool('vizpex.track.remove', {
    title: 'Remove empty track',
    summary: 'Remove a track that contains no clips. The last remaining track cannot be removed.',
    side_effect: 'project',
    tags: ['track', 'remove', 'cleanup'],
    input_schema: obj({ track_id: s.str('Track id.'), sequence_id: s.str('Optional sequence id.') }, ['track_id']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'track.remove', track_id: args.track_id, ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}) }]);
      return appliedResponse(applied, { removed_track_id: args.track_id });
    },
  }),

  tool('vizpex.track.list', {
    title: 'List tracks',
    summary: 'List tracks of a sequence with clip counts, mute/lock/hidden flags and audio strip properties.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['track', 'list', 'read'],
    input_schema: obj({ sequence_id: s.str('Sequence id (defaults to active).') }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      return { ok: true, revision: graph.revision, sequence_id: seq.id, tracks: seq.tracks.map((track) => trackSummary(track)) };
    },
  }),

  // ── marker ────────────────────────────────────────────────────────────────
  tool('vizpex.marker.add', {
    title: 'Add marker',
    summary: 'Add a named marker (with optional comment, colour and duration) to a sequence.',
    side_effect: 'project',
    tags: ['marker', 'timeline', 'annotation'],
    input_schema: obj(
      {
        sequence_id: s.str('Sequence id (defaults to active).'),
        time_sec: s.num('Marker time in seconds (>= 0).', { min: 0 }),
        name: s.str('Marker name.', { minLength: 1, maxLength: 80 }),
        comment: s.str('Optional marker comment.', { maxLength: 500 }),
        color: s.str('Optional hex colour (#RRGGBB).', { pattern: '^#[0-9a-fA-F]{6}$' }),
        duration_sec: s.num('Optional marker duration in seconds.', { exclusiveMin: 0 }),
      },
      ['time_sec', 'name'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        {
          op: 'marker.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          marker: {
            time_sec: args.time_sec,
            name: args.name,
            ...(args.comment !== undefined ? { comment: args.comment } : {}),
            ...(args.color !== undefined ? { color: args.color } : {}),
            ...(args.duration_sec !== undefined ? { duration_sec: args.duration_sec } : {}),
          },
        },
      ]);
      const markerId = lastTargetId(applied);
      const seq = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { marker_id: markerId, marker: seq.markers.find((marker) => marker.id === markerId) ?? null });
    },
  }),

  tool('vizpex.marker.remove', {
    title: 'Remove marker',
    summary: 'Remove a marker from a sequence by marker id.',
    side_effect: 'project',
    tags: ['marker', 'remove'],
    input_schema: obj({ sequence_id: s.str('Sequence id (defaults to active).'), marker_id: s.str('Marker id.') }, ['marker_id']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'marker.remove', ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), marker_id: args.marker_id }]);
      return appliedResponse(applied, { removed_marker_id: args.marker_id });
    },
  }),

  tool('vizpex.marker.list', {
    title: 'List markers',
    summary: 'List all markers on a sequence ordered by time.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['marker', 'list', 'read'],
    input_schema: obj({ sequence_id: s.str('Sequence id (defaults to active).') }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      return { ok: true, revision: graph.revision, sequence_id: seq.id, count: seq.markers.length, markers: seq.markers };
    },
  }),

  tool('vizpex.marker.add_chapter_points', {
    title: 'Add chapter points',
    summary: 'Add multiple named markers (chapters, beats, QC notes) in one atomic patch.',
    side_effect: 'project',
    tags: ['marker', 'chapters', 'batch', 'structure'],
    input_schema: obj(
      {
        sequence_id: s.str('Sequence id (defaults to active).'),
        markers: s.arr(
          'Markers to add.',
          obj(
            {
              time_sec: s.num('Marker time in seconds.', { min: 0 }),
              name: s.str('Marker name.', { minLength: 1, maxLength: 80 }),
              comment: s.str('Optional comment.', { maxLength: 500 }),
              color: s.str('Optional hex colour.', { pattern: '^#[0-9a-fA-F]{6}$' }),
              duration_sec: s.num('Optional duration in seconds.', { exclusiveMin: 0 }),
            },
            ['time_sec', 'name'],
          ),
          { minItems: 1, maxItems: 50 },
        ),
      },
      ['markers'],
    ),
    handler: async (args, ctx) => {
      const patches = (args.markers as Array<Record<string, unknown>>).map((marker) => ({
        op: 'marker.add' as const,
        ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
        marker: {
          time_sec: marker.time_sec as number,
          name: marker.name as string,
          ...(marker.comment !== undefined ? { comment: marker.comment as string } : {}),
          ...(marker.color !== undefined ? { color: marker.color as string } : {}),
          ...(marker.duration_sec !== undefined ? { duration_sec: marker.duration_sec as number } : {}),
        },
      }));
      const applied = await applyAndReadback(ctx, patches);
      const addedIds = applied.patchResult.changes.map((change) => change.target_id).filter((id): id is string => typeof id === 'string');
      const seq = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { added_marker_ids: addedIds, marker_count: seq.markers.length, markers: seq.markers });
    },
  }),
];
