import type { ProjectGraph, Sequence } from '../adapter/types.js';
import type { RecoveryStatus } from './recovery.js';

export interface SequenceSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration_sec: number;
  clip_count: number;
  track_count: number;
  marker_count: number;
  transition_count: number;
  caption_cue_count: number;
  in_point_sec: number | null;
  out_point_sec: number | null;
  active: boolean;
  backup_of?: string;
}

export interface TrackSummary {
  id: string;
  name: string;
  kind: string;
  index: number;
  locked: boolean;
  muted: boolean;
  hidden: boolean;
  gain_db: number;
  clip_count: number;
}

export interface StateSnapshot {
  ok: true;
  project: {
    id: string;
    name: string;
    revision: number;
    schema_version: string;
    active_sequence_id: string;
    updated_at: string;
    width: number;
    height: number;
    fps: number;
  };
  active_sequence: (SequenceSummary & { tracks: TrackSummary[] }) | null;
  sequences: SequenceSummary[];
  captions: { track_count: number; cue_count: number; language: string | null };
  caption_style: Record<string, string | number | boolean>;
  recovery: { blocked: boolean; pending_count: number; pending_hints: string[] };
  capability_profile?: string;
  registry?: { total: number; searchable: number; by_profile: Record<string, number>; domains: number };
  default_preset?: string;
  pointers: {
    full_graph: string;
    audit: string;
    search_tools: string;
  };
  graph?: ProjectGraph;
}

function summarizeSequence(seq: Sequence, activeId: string, captionCueCount: number): SequenceSummary {
  let clips = 0;
  for (const track of seq.tracks) clips += track.clips.length;
  return {
    id: seq.id,
    name: seq.name,
    width: seq.width,
    height: seq.height,
    fps: seq.fps,
    duration_sec: seq.duration_sec,
    clip_count: clips,
    track_count: seq.tracks.length,
    marker_count: seq.markers.length,
    transition_count: seq.transitions.length,
    caption_cue_count: captionCueCount,
    in_point_sec: seq.in_point_sec,
    out_point_sec: seq.out_point_sec,
    active: seq.id === activeId,
    ...(seq.backup_of ? { backup_of: seq.backup_of } : {}),
  };
}

export interface SnapshotExtras {
  recovery?: RecoveryStatus;
  profile?: string;
  registry?: { total: number; searchable: number; by_profile: Record<string, number>; domains: number };
  defaultPreset?: string;
  includeGraph?: boolean;
}

export function buildStateSnapshot(graph: ProjectGraph, extras: SnapshotExtras = {}): StateSnapshot {
  const active = graph.sequences.find((seq) => seq.id === graph.active_sequence_id) ?? null;
  const sequences = graph.sequences.map((seq) =>
    summarizeSequence(seq, graph.active_sequence_id, graph.caption_tracks.find((track) => track.sequence_id === seq.id)?.cues.length ?? 0),
  );
  const activeSummary = sequences.find((s) => s.active) ?? null;
  const activeCaptionTrack = active ? graph.caption_tracks.find((track) => track.sequence_id === active.id) : undefined;
  const totalCues = graph.caption_tracks.reduce((sum, track) => sum + track.cues.length, 0);

  const snapshot: StateSnapshot = {
    ok: true,
    project: {
      id: graph.project_id,
      name: graph.name,
      revision: graph.revision,
      schema_version: graph.schema_version,
      active_sequence_id: graph.active_sequence_id,
      updated_at: graph.updated_at,
      width: graph.settings.width,
      height: graph.settings.height,
      fps: graph.settings.fps,
    },
    active_sequence:
      active && activeSummary
        ? {
            ...activeSummary,
            tracks: active.tracks
              .slice()
              .sort((a, b) => a.index - b.index)
              .map((track) => ({
                id: track.id,
                name: track.name,
                kind: track.kind,
                index: track.index,
                locked: track.locked,
                muted: track.muted,
                hidden: track.hidden,
                gain_db: track.gain_db,
                clip_count: track.clips.length,
              })),
          }
        : null,
    sequences,
    captions: {
      track_count: graph.caption_tracks.length,
      cue_count: totalCues,
      language: activeCaptionTrack?.language ?? null,
    },
    caption_style: { ...graph.caption_style },
    recovery: {
      blocked: extras.recovery?.blocked ?? false,
      pending_count: extras.recovery?.pending_count ?? 0,
      pending_hints: (extras.recovery?.pending ?? []).map((record) => `${record.token_hint} · ${record.tool ?? 'host operation'} · ${record.created_at}`),
    },
    pointers: {
      full_graph: 'vizpex://project/graph',
      audit: 'Call vizpex.audit_timeline before and after edits.',
      search_tools: 'Call vizpex.search_tools to find a domain tool, then vizpex.invoke_tool with expected_revision.',
    },
  };
  if (extras.profile) snapshot.capability_profile = extras.profile;
  if (extras.registry) snapshot.registry = extras.registry;
  if (extras.defaultPreset) snapshot.default_preset = extras.defaultPreset;
  if (extras.includeGraph) snapshot.graph = graph;
  return snapshot;
}
