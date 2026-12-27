import type { Clip, EditorPatch, EditorPatchOp, ProjectGraph, Sequence, Track } from '../adapter/types.js';
import { NotFoundError, PatchInvalidError } from '../adapter/errors.js';
import type { ToolContext } from './types.js';
import { VizpexError, type ToolResult } from '../util/result.js';

export interface ReadbackSummary {
  revision: number;
  project_id: string;
  active_sequence_id: string;
  active_sequence: {
    id: string;
    name: string;
    duration_sec: number;
    fps: number;
    width: number;
    height: number;
    track_count: number;
    clip_count: number;
    marker_count: number;
    transition_count: number;
    caption_cue_count: number;
  } | null;
}

export function summarizeReadback(graph: ProjectGraph): ReadbackSummary {
  const seq = graph.sequences.find((s) => s.id === graph.active_sequence_id) ?? null;
  let clipCount = 0;
  if (seq) for (const track of seq.tracks) clipCount += track.clips.length;
  return {
    revision: graph.revision,
    project_id: graph.project_id,
    active_sequence_id: graph.active_sequence_id,
    active_sequence: seq
      ? {
          id: seq.id,
          name: seq.name,
          duration_sec: seq.duration_sec,
          fps: seq.fps,
          width: seq.width,
          height: seq.height,
          track_count: seq.tracks.length,
          clip_count: clipCount,
          marker_count: seq.markers.length,
          transition_count: seq.transitions.length,
          caption_cue_count: graph.caption_tracks.find((t) => t.sequence_id === seq.id)?.cues.length ?? 0,
        }
      : null,
  };
}

export function requireExpectedRevision(ctx: ToolContext): number {
  if (ctx.expectedRevision === undefined) {
    throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'Project mutations require expected_revision. Read the current revision with vizpex.get_state_snapshot first.');
  }
  return ctx.expectedRevision;
}

export function sequenceById(graph: ProjectGraph, sequenceId?: string): Sequence {
  const id = sequenceId ?? graph.active_sequence_id;
  const seq = graph.sequences.find((s) => s.id === id);
  if (!seq) throw new NotFoundError('sequence', id);
  return seq;
}

export interface LocatedTrack {
  sequence: Sequence;
  track: Track;
}

export function findTrackAnywhere(graph: ProjectGraph, trackId: string, sequenceId?: string): LocatedTrack {
  if (sequenceId) {
    const sequence = sequenceById(graph, sequenceId);
    const track = sequence.tracks.find((t) => t.id === trackId);
    if (!track) throw new NotFoundError('track', trackId);
    return { sequence, track };
  }
  for (const sequence of graph.sequences) {
    const track = sequence.tracks.find((t) => t.id === trackId);
    if (track) return { sequence, track };
  }
  throw new NotFoundError('track', trackId);
}

export interface LocatedClip {
  sequence: Sequence;
  track: Track;
  clip: Clip;
}

export function findClipAnywhere(graph: ProjectGraph, clipId: string): LocatedClip {
  for (const sequence of graph.sequences) {
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return { sequence, track, clip };
    }
  }
  throw new NotFoundError('clip', clipId);
}

export function findClipInSequence(sequence: Sequence, clipId: string): LocatedClip {
  for (const track of sequence.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { sequence, track, clip };
  }
  throw new NotFoundError('clip', clipId);
}

export function clipSummary(clip: Clip, track?: Track): Record<string, unknown> {
  return {
    id: clip.id,
    name: clip.name,
    media_kind: clip.media_kind,
    media_path: clip.media_path,
    track_id: clip.track_id,
    ...(track ? { track_name: track.name } : {}),
    start_sec: clip.start_sec,
    end_sec: clip.end_sec,
    duration_sec: Number((clip.end_sec - clip.start_sec).toFixed(6)),
    source_in_sec: clip.source_in_sec,
    source_out_sec: clip.source_out_sec,
    enabled: clip.enabled,
    properties: clip.properties,
    keyframe_count: clip.keyframes.length,
    effect_count: clip.effects.length,
    ...(clip.linked_clip_ids ? { linked_clip_ids: clip.linked_clip_ids } : {}),
    ...(clip.proxy_path ? { proxy_path: clip.proxy_path } : {}),
  };
}

export function sequenceSummary(seq: Sequence, activeId: string): Record<string, unknown> {
  let clipCount = 0;
  for (const track of seq.tracks) clipCount += track.clips.length;
  return {
    id: seq.id,
    name: seq.name,
    width: seq.width,
    height: seq.height,
    fps: seq.fps,
    duration_sec: seq.duration_sec,
    track_count: seq.tracks.length,
    clip_count: clipCount,
    marker_count: seq.markers.length,
    transition_count: seq.transitions.length,
    in_point_sec: seq.in_point_sec,
    out_point_sec: seq.out_point_sec,
    active: seq.id === activeId,
    ...(seq.backup_of ? { backup_of: seq.backup_of } : {}),
    created_at: seq.created_at,
  };
}

export function trackSummary(track: Track): Record<string, unknown> {
  return {
    id: track.id,
    name: track.name,
    kind: track.kind,
    index: track.index,
    locked: track.locked,
    muted: track.muted,
    hidden: track.hidden,
    gain_db: track.gain_db,
    pan: track.pan,
    clip_count: track.clips.length,
    properties: track.properties,
  };
}

export interface AppliedResult {
  patchResult: {
    revision: number;
    project_id: string;
    applied: number;
    operations: EditorPatchOp[];
    changes: Array<{ op: EditorPatchOp; target_id?: string; sequence_id?: string }>;
    replayed?: boolean;
  };
  graph: ProjectGraph;
  readback: ReadbackSummary;
}

/**
 * Apply patches with the gateway-validated expected revision and idempotency
 * key, then read the project graph back so every mutation result carries
 * verified post-edit state.
 */
export async function applyAndReadback(ctx: ToolContext, patches: EditorPatch[], options: { skipReadback?: boolean } = {}): Promise<AppliedResult> {
  const expectedRevision = requireExpectedRevision(ctx);
  if (patches.length === 0) throw new PatchInvalidError('At least one patch is required.');
  const patchResult = await ctx.adapter.applyPatch(patches, {
    expectedRevision,
    idempotencyKey: ctx.idempotencyKey,
    source: ctx.toolName,
  });
  const graph = options.skipReadback ? await ctx.adapter.getProjectGraph() : await ctx.adapter.getProjectGraph();
  return {
    patchResult: {
      revision: patchResult.revision,
      project_id: patchResult.project_id,
      applied: patchResult.applied,
      operations: patchResult.operations,
      changes: patchResult.changes,
      ...(patchResult.replayed ? { replayed: true } : {}),
    },
    graph,
    readback: summarizeReadback(graph),
  };
}

export function appliedResponse(applied: AppliedResult, extra: Record<string, unknown> = {}): ToolResult {
  return {
    ok: true,
    revision: applied.readback.revision,
    ...extra,
    operations: applied.patchResult.operations,
    applied: applied.patchResult.applied,
    ...(applied.patchResult.replayed ? { replayed: true } : {}),
    readback: applied.readback,
  };
}

/** True when a patch target was created and the caller wants its id. */
export function lastTargetId(applied: AppliedResult): string | undefined {
  const changes = applied.patchResult.changes;
  return changes.length > 0 ? changes[changes.length - 1]?.target_id : undefined;
}

export function explorePatchTarget(graph: ProjectGraph, sequenceId?: string): Sequence {
  return sequenceById(graph, sequenceId);
}
