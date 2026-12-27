import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CAPTION_STYLE,
  DEFAULT_TRACK_PROPERTIES,
  type Clip,
  type ClipInput,
  type ProjectGraph,
  type Sequence,
  type Track,
  type TrackKind,
} from './types.js';

function isoNow(): string {
  return new Date().toISOString();
}

function baseTrack(id: string, name: string, kind: TrackKind, index: number): Track {
  return {
    id,
    name,
    kind,
    index,
    locked: false,
    muted: false,
    hidden: false,
    gain_db: 0,
    pan: 0,
    properties: structuredClone(DEFAULT_TRACK_PROPERTIES),
    clips: [],
  };
}

export function createSequence(options: {
  id?: string;
  name?: string;
  width?: number;
  height?: number;
  fps?: number;
  withTracks?: boolean;
} = {}): Sequence {
  const id = options.id ?? `seq_${randomUUID().slice(0, 8)}`;
  const seq: Sequence = {
    id,
    name: options.name ?? 'Sequence 01',
    width: options.width ?? 1080,
    height: options.height ?? 1920,
    fps: options.fps ?? 30,
    duration_sec: 0,
    tracks: [],
    markers: [],
    transitions: [],
    in_point_sec: null,
    out_point_sec: null,
    created_at: isoNow(),
  };
  if (options.withTracks !== false) {
    seq.tracks = [
      baseTrack(`trk_${randomUUID().slice(0, 8)}`, 'G1', 'graphic', 2),
      baseTrack(`trk_${randomUUID().slice(0, 8)}`, 'V1', 'video', 0),
      baseTrack(`trk_${randomUUID().slice(0, 8)}`, 'A1', 'audio', 1),
    ];
  }
  return seq;
}

export function createEmptyProjectGraph(options: { name?: string; width?: number; height?: number; fps?: number; withTracks?: boolean } = {}): ProjectGraph {
  const now = isoNow();
  const seq = createSequence({
    name: 'Sequence 01',
    width: options.width ?? 1080,
    height: options.height ?? 1920,
    fps: options.fps ?? 30,
    withTracks: options.withTracks ?? true,
  });
  return {
    schema_version: '1.0',
    project_id: `prj_${randomUUID().slice(0, 8)}`,
    name: options.name ?? 'Untitled Vizpex Project',
    revision: 1,
    active_sequence_id: seq.id,
    settings: {
      width: seq.width,
      height: seq.height,
      fps: seq.fps,
      sample_rate: 48_000,
      channels: 2,
      color_space: 'bt709',
    },
    sequences: [seq],
    caption_tracks: [],
    caption_style: structuredClone(DEFAULT_CAPTION_STYLE),
    created_at: now,
    updated_at: now,
  };
}

export function normalizeClipInput(input: ClipInput, id: string, trackId: string): Clip {
  const sourceIn = input.source_in_sec ?? 0;
  const sourceOut = input.source_out_sec ?? sourceIn + (input.end_sec - input.start_sec);
  return {
    id: input.id ?? id,
    name: input.name,
    media_path: input.media_path ?? null,
    media_kind: input.media_kind ?? 'video',
    track_id: trackId,
    start_sec: input.start_sec,
    end_sec: input.end_sec,
    source_in_sec: sourceIn,
    source_out_sec: sourceOut,
    enabled: input.enabled ?? true,
    properties: input.properties ? structuredClone(input.properties) : {},
    keyframes: (input.keyframes ?? []).map((kf) => ({
      ...kf,
      id: kf.id ?? `kf_${randomUUID().slice(0, 8)}`,
      interpolation: kf.interpolation ?? 'linear',
    })),
    effects: (input.effects ?? []).map((effect) => ({
      ...effect,
      id: effect.id ?? `fx_${randomUUID().slice(0, 8)}`,
      enabled: effect.enabled ?? true,
      params: effect.params ? structuredClone(effect.params) : {},
    })),
    ...(input.linked_clip_ids ? { linked_clip_ids: [...input.linked_clip_ids] } : {}),
    ...(input.proxy_path !== undefined ? { proxy_path: input.proxy_path } : {}),
  };
}

export { baseTrack };
