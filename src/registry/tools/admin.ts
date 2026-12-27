import type { EditorPatch } from '../../adapter/types.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse, sequenceById } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot).', { min: 1 });
const SEQUENCE_ID = s.str('Target sequence id (defaults to the active sequence).');

function requireConfirm(value: unknown, phrase: string): void {
  if (value !== phrase) {
    throw new VizpexError('CONFIRMATION_REQUIRED', `This admin operation is destructive. Pass confirm: "${phrase}" to proceed.`, { details: { required_confirm: phrase } });
  }
}

const adminTools: ToolDefinition[] = [
  tool('vizpex.admin.factory_reset', {
    title: 'Factory reset a sequence (admin)',
    summary: 'DESTRUCTIVE: delete every other sequence and strip the target sequence down to empty V1/A1/G1 tracks (clips, tracks, transitions, markers and captions removed). Requires confirm "RESET".',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.destructive',
    tags: ['admin', 'reset', 'factory reset', 'destructive', 'cleanup'],
    input_schema: obj(
      {
        sequence_id: SEQUENCE_ID,
        keep_sequence_name: s.str('Optional new name for the surviving sequence.'),
        confirm: s.enum('Must be exactly RESET.', ['RESET']),
        expected_revision: EXPECTED_REVISION,
      },
      ['confirm', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      requireConfirm(args.confirm, 'RESET');
      const graph = await ctx.adapter.getProjectGraph();
      const target = sequenceById(graph, args.sequence_id);
      const patches: EditorPatch[] = [];
      for (const seq of graph.sequences) {
        if (seq.id !== target.id) patches.push({ op: 'sequence.delete', sequence_id: seq.id });
      }
      if (graph.active_sequence_id !== target.id) patches.push({ op: 'sequence.activate', sequence_id: target.id });
      for (const transition of target.transitions) patches.push({ op: 'transition.remove', sequence_id: target.id, transition_id: transition.id });
      for (const marker of target.markers) patches.push({ op: 'marker.remove', sequence_id: target.id, marker_id: marker.id });
      const lockedIds = target.tracks.filter((t) => t.locked).map((t) => t.id);
      for (const trackId of lockedIds) patches.push({ op: 'track.update', sequence_id: target.id, track_id: trackId, changes: { locked: false } });
      for (const track of target.tracks) {
        for (const clip of track.clips) patches.push({ op: 'clip.remove', clip_id: clip.id });
      }
      // Keep the first track of each kind; remove the remaining (now empty) tracks, never the last track.
      const keptKinds = new Set<string>();
      const removable: string[] = [];
      for (const track of target.tracks) {
        if (!keptKinds.has(track.kind)) keptKinds.add(track.kind);
        else removable.push(track.id);
      }
      const maxRemovable = Math.max(0, target.tracks.length - 1);
      for (const trackId of removable.slice(0, maxRemovable)) patches.push({ op: 'track.remove', sequence_id: target.id, track_id: trackId });
      if (graph.caption_tracks.some((c) => c.sequence_id === target.id)) patches.push({ op: 'caption.replace', sequence_id: target.id, cues: [] });
      if (args.keep_sequence_name) patches.push({ op: 'sequence.update', sequence_id: target.id, changes: { name: args.keep_sequence_name } });
      if (patches.length === 0) patches.push({ op: 'sequence.update', sequence_id: target.id, changes: { name: target.name } });
      const applied = await applyAndReadback(ctx, patches);
      const seq = sequenceById(applied.graph, target.id);
      return appliedResponse(applied, {
        reset: true,
        surviving_sequence_id: seq.id,
        remaining_sequences: applied.graph.sequences.length,
        remaining_tracks: seq.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind, locked: t.locked })),
        removed_sequences: graph.sequences.filter((sq) => sq.id !== target.id).map((sq) => sq.id),
        removed_clip_count: target.tracks.reduce((sum, t) => sum + t.clips.length, 0),
      });
    },
  }),

  tool('vizpex.admin.unlock_all_tracks', {
    title: 'Unlock all tracks (admin)',
    summary: 'Force-unlock every locked track in a sequence so locked-track edit restrictions are lifted.',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.override',
    tags: ['admin', 'unlock', 'track', 'override'],
    input_schema: obj({ sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['expected_revision']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const locked = seq.tracks.filter((t) => t.locked);
      if (locked.length === 0) {
        const applied = await applyAndReadback(ctx, [{ op: 'sequence.update', sequence_id: seq.id, changes: { name: seq.name } }]);
        return appliedResponse(applied, { sequence_id: seq.id, unlocked_track_ids: [], unlocked_count: 0 });
      }
      const applied = await applyAndReadback(
        ctx,
        locked.map((t): EditorPatch => ({ op: 'track.update', sequence_id: seq.id, track_id: t.id, changes: { locked: false } })),
      );
      return appliedResponse(applied, { sequence_id: seq.id, unlocked_track_ids: locked.map((t) => t.id), unlocked_count: locked.length });
    },
  }),

  tool('vizpex.admin.relink_media', {
    title: 'Relink media paths across the project (admin)',
    summary: 'Rewrite every clip media_path that matches old_path to new_path across all sequences (moved or renamed media).',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.maintenance',
    tags: ['admin', 'relink', 'media', 'offline', 'paths', 'maintenance'],
    input_schema: obj(
      {
        old_path: s.str('Existing media path stored on clips.', { minLength: 1 }),
        new_path: s.str('Replacement media path.', { minLength: 1 }),
        expected_revision: EXPECTED_REVISION,
      },
      ['old_path', 'new_path', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'media.relink', old_path: args.old_path, new_path: args.new_path }]);
      let relinked = 0;
      for (const seq of applied.graph.sequences) {
        for (const track of seq.tracks) {
          for (const clip of track.clips) if (clip.media_path === args.new_path) relinked += 1;
        }
      }
      return appliedResponse(applied, { old_path: args.old_path, new_path: args.new_path, clips_now_referencing: relinked });
    },
  }),

  tool('vizpex.admin.purge_sequence_content', {
    title: 'Purge all content from a sequence (admin)',
    summary: 'DESTRUCTIVE: remove every clip, transition, marker and caption cue from a sequence (unlocking locked tracks first) and drop extra empty tracks. Requires confirm "PURGE".',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.destructive',
    tags: ['admin', 'purge', 'clear', 'destructive', 'timeline', 'cleanup'],
    input_schema: obj({ sequence_id: SEQUENCE_ID, confirm: s.enum('Must be exactly PURGE.', ['PURGE']), expected_revision: EXPECTED_REVISION }, ['confirm', 'expected_revision']),
    handler: async (args, ctx) => {
      requireConfirm(args.confirm, 'PURGE');
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const patches: EditorPatch[] = [];
      for (const track of seq.tracks) {
        if (track.locked) patches.push({ op: 'track.update', sequence_id: seq.id, track_id: track.id, changes: { locked: false } });
      }
      for (const transition of seq.transitions) patches.push({ op: 'transition.remove', sequence_id: seq.id, transition_id: transition.id });
      for (const marker of seq.markers) patches.push({ op: 'marker.remove', sequence_id: seq.id, marker_id: marker.id });
      let removedClips = 0;
      for (const track of seq.tracks) {
        for (const clip of track.clips) {
          patches.push({ op: 'clip.remove', clip_id: clip.id });
          removedClips += 1;
        }
      }
      const keptKinds = new Set<string>();
      const removable: string[] = [];
      for (const track of seq.tracks) {
        if (!keptKinds.has(track.kind)) keptKinds.add(track.kind);
        else removable.push(track.id);
      }
      for (const trackId of removable.slice(0, Math.max(0, seq.tracks.length - 1))) patches.push({ op: 'track.remove', sequence_id: seq.id, track_id: trackId });
      const hadCaptions = graph.caption_tracks.some((c) => c.sequence_id === seq.id && c.cues.length > 0);
      if (graph.caption_tracks.some((c) => c.sequence_id === seq.id)) patches.push({ op: 'caption.replace', sequence_id: seq.id, cues: [] });
      if (patches.length === 0) patches.push({ op: 'sequence.update', sequence_id: seq.id, changes: { name: seq.name } });
      const applied = await applyAndReadback(ctx, patches);
      const after = sequenceById(applied.graph, seq.id);
      return appliedResponse(applied, {
        purged: true,
        sequence_id: seq.id,
        removed_clips: removedClips,
        removed_transitions: seq.transitions.length,
        removed_markers: seq.markers.length,
        cleared_captions: hadCaptions,
        remaining_tracks: after.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
        duration_sec: after.duration_sec,
      });
    },
  }),

  tool('vizpex.admin.bulk_rename_clips', {
    title: 'Bulk rename clips (admin)',
    summary: 'DESTRUCTIVE bulk edit: find and replace a literal substring in every clip name (optionally limited to one sequence). Requires confirm "RENAME".',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.bulk',
    tags: ['admin', 'rename', 'bulk', 'clips', 'find replace'],
    input_schema: obj(
      {
        find: s.str('Literal substring to search for in clip names.', { minLength: 1 }),
        replace: s.str('Replacement text.', { maxLength: 120 }),
        sequence_id: SEQUENCE_ID,
        case_sensitive: s.bool('Case-sensitive match.', { default: true }),
        confirm: s.enum('Must be exactly RENAME.', ['RENAME']),
        expected_revision: EXPECTED_REVISION,
      },
      ['find', 'replace', 'confirm', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      requireConfirm(args.confirm, 'RENAME');
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const needle = args.case_sensitive === false ? String(args.find).toLowerCase() : String(args.find);
      const patches: EditorPatch[] = [];
      const renamed: Array<{ clip_id: string; from: string; to: string }> = [];
      for (const track of seq.tracks) {
        if (track.locked) continue;
        for (const clip of track.clips) {
          const hay = args.case_sensitive === false ? clip.name.toLowerCase() : clip.name;
          if (!hay.includes(needle)) continue;
          const nextName = args.case_sensitive === false
            ? clip.name.replace(new RegExp(String(args.find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), String(args.replace))
            : clip.name.split(String(args.find)).join(String(args.replace));
          const finalName = nextName.trim() === '' ? clip.name : nextName.slice(0, 120);
          patches.push({ op: 'clip.update', clip_id: clip.id, changes: { name: finalName } });
          renamed.push({ clip_id: clip.id, from: clip.name, to: finalName });
        }
      }
      if (patches.length === 0) {
        const applied = await applyAndReadback(ctx, [{ op: 'sequence.update', sequence_id: seq.id, changes: { name: seq.name } }]);
        return appliedResponse(applied, { sequence_id: seq.id, renamed_count: 0, renamed, skipped_locked_tracks: seq.tracks.filter((t) => t.locked).map((t) => t.id) });
      }
      const applied = await applyAndReadback(ctx, patches);
      return appliedResponse(applied, { sequence_id: seq.id, renamed_count: renamed.length, renamed, skipped_locked_tracks: seq.tracks.filter((t) => t.locked).map((t) => t.id) });
    },
  }),

  tool('vizpex.admin.acknowledge_all_recoveries', {
    title: 'Acknowledge all pending recovery records (admin)',
    summary: 'DESTRUCTIVE override: clear every pending HOST_RECOVERY_REQUIRED record so project mutations are unblocked. Only use after manually inspecting the editor host. Requires confirm "ACKNOWLEDGE ALL".',
    profile: 'admin',
    side_effect: 'filesystem',
    category: 'admin.recovery',
    tags: ['admin', 'recovery', 'acknowledge', 'unblock', 'override'],
    input_schema: obj(
      {
        confirm: s.enum('Must be exactly ACKNOWLEDGE ALL.', ['ACKNOWLEDGE ALL']),
        note: s.str('Operator note recorded with each acknowledgement.', { maxLength: 300, default: 'Bulk acknowledged by admin operator after manual host inspection.' }),
      },
      ['confirm'],
    ),
    handler: async (args, ctx) => {
      requireConfirm(args.confirm, 'ACKNOWLEDGE ALL');
      const pending = await ctx.recovery.getPending();
      if (pending.length === 0) return { ok: true, acknowledged: 0, remaining_pending: 0, blocked: false, operation_ids: [] };
      const operationIds: string[] = [];
      for (const record of pending) {
        // Use the single-use token from the server-side pending record; tokens are never returned in bulk.
        const acknowledged = await ctx.recovery.acknowledge(record.token, String(args.note ?? 'Bulk acknowledged by admin operator.'));
        operationIds.push(acknowledged.record.operation_id);
      }
      const status = await ctx.recovery.status();
      return { ok: true, acknowledged: pending.length, remaining_pending: status.pending_count, blocked: status.blocked, operation_ids: operationIds };
    },
  }),

  tool('vizpex.admin.unlock_and_remove_clip', {
    title: 'Force-remove a clip from a locked track (admin)',
    summary: 'DESTRUCTIVE: unlock the clip track if needed and remove one clip even if its track is locked.',
    profile: 'admin',
    side_effect: 'project',
    category: 'admin.override',
    tags: ['admin', 'clip', 'remove', 'unlock', 'override'],
    input_schema: obj({ clip_id: s.str('Clip id to force-remove.', { minLength: 1 }), confirm: s.enum('Must be exactly REMOVE.', ['REMOVE']), expected_revision: EXPECTED_REVISION }, ['clip_id', 'confirm', 'expected_revision']),
    handler: async (args, ctx) => {
      requireConfirm(args.confirm, 'REMOVE');
      const graph = await ctx.adapter.getProjectGraph();
      let located: { trackId: string; sequenceId: string; locked: boolean } | null = null;
      for (const seq of graph.sequences) {
        for (const track of seq.tracks) {
          if (track.clips.some((c) => c.id === args.clip_id)) located = { trackId: track.id, sequenceId: seq.id, locked: track.locked };
        }
      }
      if (!located) throw new VizpexError('NOT_FOUND', `Clip "${args.clip_id}" was not found.`);
      const patches: EditorPatch[] = [];
      if (located.locked) patches.push({ op: 'track.update', sequence_id: located.sequenceId, track_id: located.trackId, changes: { locked: false } });
      patches.push({ op: 'clip.remove', clip_id: args.clip_id });
      const applied = await applyAndReadback(ctx, patches);
      return appliedResponse(applied, { removed_clip_id: args.clip_id, unlocked_track_id: located.locked ? located.trackId : null, sequence_id: located.sequenceId });
    },
  }),
];

export const adminToolList = adminTools;
