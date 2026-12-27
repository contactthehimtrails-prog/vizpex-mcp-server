import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CAPTION_STYLE,
  type AdapterHealth,
  type AppliedChange,
  type ApplyPatchOptions,
  type ApplyPatchResult,
  type CheckpointInfo,
  type Clip,
  type DryRunResult,
  type EasingTuple,
  type EditorAdapter,
  type EditorPatch,
  type Interpolation,
  type ProjectGraph,
  type RollbackResult,
  type Sequence,
  type Track,
  type TrackKind,
  type Transition,
} from './types.js';
import { PatchInvalidError, NotFoundError, RevisionConflictError } from './errors.js';
import { createEmptyProjectGraph, createSequence, normalizeClipInput, baseTrack } from './factory.js';
import { VizpexError } from '../util/result.js';
import { deepClone, pathExists, readJsonFile, sha256Hex, writeJsonAtomic } from '../util/fs.js';
import { clamp } from '../util/fs.js';

interface StoredEntry extends CheckpointInfo {
  graph: ProjectGraph;
}

interface IdempotencyRecord {
  fingerprint: string;
  at: number;
  result: ApplyPatchResult;
}

interface LocalStoreFile {
  schema_version: '1.0';
  graph: ProjectGraph;
  undo_stack: StoredEntry[];
  redo_stack: StoredEntry[];
  named_checkpoints: StoredEntry[];
  idempotency: Record<string, IdempotencyRecord>;
  next_checkpoint_number: number;
}

export interface LocalEditorAdapterOptions {
  /** JSON file for persistence. Omit or pass null for an in-memory store. */
  filePath?: string | null;
  initialGraph?: ProjectGraph;
  autoCheckpoint?: boolean;
  maxHistory?: number;
}

const EPS = 1e-6;
const PROPERTY_PATTERN = /^[a-z][a-z0-9_]*$/;
const STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_HISTORY_DEFAULT = 50;

const EASING_NAMES: Record<string, EasingTuple> = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
  'back-out': [0.34, 1.56, 0.64, 1],
  'expo-out': [0.16, 1, 0.3, 1],
  spring: [0.34, 1.56, 0.64, 1],
};

function nowIso(): string {
  return new Date().toISOString();
}

function assertFiniteNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PatchInvalidError(`${name} must be a finite number.`);
  }
  return value;
}

function assertPositive(value: number, name: string): number {
  assertFiniteNumber(value, name);
  if (value <= 0) throw new PatchInvalidError(`${name} must be greater than 0.`);
  return value;
}

function assertProperty(property: string): string {
  if (typeof property !== 'string' || !PROPERTY_PATTERN.test(property) || STATE_KEYS.has(property)) {
    throw new PatchInvalidError(`Invalid property name "${String(property)}". Use snake_case identifiers.`);
  }
  return property;
}

function normalizeEasing(easing: EasingTuple | string | undefined): EasingTuple | undefined {
  if (easing === undefined) return undefined;
  if (typeof easing === 'string') {
    const resolved = EASING_NAMES[easing];
    if (!resolved) {
      throw new PatchInvalidError(`Unknown easing "${easing}". Use a cubic-bezier tuple or one of: ${Object.keys(EASING_NAMES).join(', ')}.`);
    }
    return [...resolved] as EasingTuple;
  }
  if (!Array.isArray(easing) || easing.length !== 4 || easing.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new PatchInvalidError('easing must be a four-number cubic-bezier tuple.');
  }
  return [...easing] as EasingTuple;
}

function cloneValue<T>(value: T): T {
  return deepClone(value);
}

function sequenceDuration(seq: Sequence): number {
  let max = 0;
  for (const track of seq.tracks) {
    for (const clip of track.clips) max = Math.max(max, clip.end_sec);
  }
  return Number(max.toFixed(6));
}

function getSequence(graph: ProjectGraph, sequenceId?: string): Sequence {
  const id = sequenceId ?? graph.active_sequence_id;
  const seq = graph.sequences.find((s) => s.id === id);
  if (!seq) throw new NotFoundError('sequence', id);
  return seq;
}

interface LocatedTrack {
  seq: Sequence;
  track: Track;
}

function findTrack(graph: ProjectGraph, trackId: string, sequenceId?: string): LocatedTrack {
  if (sequenceId) {
    const seq = getSequence(graph, sequenceId);
    const track = seq.tracks.find((t) => t.id === trackId);
    if (!track) throw new NotFoundError('track', trackId);
    return { seq, track };
  }
  for (const seq of graph.sequences) {
    const track = seq.tracks.find((t) => t.id === trackId);
    if (track) return { seq, track };
  }
  throw new NotFoundError('track', trackId);
}

interface LocatedClip {
  seq: Sequence;
  track: Track;
  clip: Clip;
}

function findClip(graph: ProjectGraph, clipId: string): LocatedClip {
  for (const seq of graph.sequences) {
    for (const track of seq.tracks) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return { seq, track, clip };
    }
  }
  throw new NotFoundError('clip', clipId);
}

function findClipInSequence(seq: Sequence, clipId: string): LocatedClip {
  for (const track of seq.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { seq, track, clip };
  }
  throw new NotFoundError('clip', clipId);
}

function kindError(kind: string): never {
  throw new PatchInvalidError(`Track kind "${kind}" cannot hold timeline clips.`);
}

function ensureClipFitsTrack(clip: Pick<Clip, 'media_kind' | 'name' | 'track_id'>, track: Track): void {
  if (track.kind === 'caption') kindError(track.kind);
  if (clip.media_kind === 'audio' && track.kind !== 'audio') {
    throw new PatchInvalidError(`Audio clip "${clip.name}" must be placed on an audio track.`);
  }
  if (clip.media_kind !== 'audio' && track.kind === 'audio') {
    throw new PatchInvalidError(`Clip "${clip.name}" (${clip.media_kind}) cannot be placed on audio track "${track.name}".`);
  }
}

function defaultTrackFor(seq: Sequence, mediaKind: string): Track | undefined {
  if (mediaKind === 'audio') return seq.tracks.find((t) => t.kind === 'audio');
  if (mediaKind === 'title' || mediaKind === 'graphic' || mediaKind === 'generated') {
    return seq.tracks.find((t) => t.kind === 'graphic') ?? seq.tracks.find((t) => t.kind === 'video');
  }
  return seq.tracks.find((t) => t.kind === 'video');
}

function validateTrackName(name: string): string {
  if (typeof name !== 'string' || name.trim() === '' || name.length > 64) {
    throw new PatchInvalidError('Track name must be between 1 and 64 characters.');
  }
  return name.trim();
}

function validateTrackKind(kind: string): TrackKind {
  if (kind !== 'video' && kind !== 'audio' && kind !== 'graphic' && kind !== 'caption') {
    throw new PatchInvalidError(`Invalid track kind "${kind}".`);
  }
  return kind;
}

function clipSpeed(clip: Clip): number {
  const speed = clip.properties.speed;
  return typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? speed : 1;
}

function applyClipRemove(seq: Sequence, track: Track, clipId: string): string[] {
  const index = track.clips.findIndex((c) => c.id === clipId);
  if (index < 0) throw new NotFoundError('clip', clipId);
  const [removed] = track.clips.splice(index, 1);
  seq.transitions = seq.transitions.filter((t) => t.from_clip_id !== clipId && t.to_clip_id !== clipId);
  for (const t of seq.tracks) {
    for (const c of t.clips) {
      if (c.linked_clip_ids?.includes(clipId)) {
        c.linked_clip_ids = c.linked_clip_ids.filter((id) => id !== clipId);
      }
    }
  }
  return [removed?.id ?? clipId];
}

interface MutationOutcome {
  changes: AppliedChange[];
  summary: string[];
}

function applyOnePatch(graph: ProjectGraph, patch: EditorPatch): MutationOutcome {
  const changes: AppliedChange[] = [];
  const summary: string[] = [];

  switch (patch.op) {
    case 'project.update_settings': {
      const allowed = new Set(['width', 'height', 'fps', 'sample_rate', 'channels', 'color_space', 'audio_target_lufs', 'audio_true_peak_db']);
      for (const [key, value] of Object.entries(patch.changes)) {
        if (!allowed.has(key)) throw new PatchInvalidError(`Unknown project setting "${key}".`, patch.op);
        if (key === 'color_space') {
          if (typeof value !== 'string' || value.trim() === '') throw new PatchInvalidError('color_space must be a non-empty string.', patch.op);
        } else if (key === 'audio_target_lufs' || key === 'audio_true_peak_db') {
          if (value !== undefined) assertFiniteNumber(value, key);
        } else {
          assertPositive(assertFiniteNumber(value, key), key);
        }
        (graph.settings as unknown as Record<string, unknown>)[key] = value;
      }
      changes.push({ op: patch.op });
      summary.push(`Updated project settings: ${Object.keys(patch.changes).join(', ') || 'none'}`);
      break;
    }

    case 'sequence.create': {
      if (typeof patch.name !== 'string' || patch.name.trim() === '') {
        throw new PatchInvalidError('Sequence name is required.', patch.op);
      }
      const id = patch.id ?? `seq_${randomUUID().slice(0, 8)}`;
      if (graph.sequences.some((s) => s.id === id)) throw new PatchInvalidError(`Sequence id "${id}" already exists.`, patch.op);
      const seq = createSequence({
        id,
        name: patch.name.trim(),
        width: patch.width ?? graph.settings.width,
        height: patch.height ?? graph.settings.height,
        fps: patch.fps ?? graph.settings.fps,
      });
      if (patch.width !== undefined) assertPositive(patch.width, 'width');
      if (patch.height !== undefined) assertPositive(patch.height, 'height');
      if (patch.fps !== undefined) assertPositive(patch.fps, 'fps');
      graph.sequences.push(seq);
      graph.active_sequence_id = seq.id;
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: seq.id });
      summary.push(`Created sequence "${seq.name}" (${seq.id}).`);
      break;
    }

    case 'sequence.update': {
      const seq = getSequence(graph, patch.sequence_id);
      const { name, width, height, fps } = patch.changes;
      if (name !== undefined) {
        if (typeof name !== 'string' || name.trim() === '') throw new PatchInvalidError('Sequence name cannot be empty.', patch.op);
        seq.name = name.trim();
      }
      if (width !== undefined) seq.width = assertPositive(width, 'width');
      if (height !== undefined) seq.height = assertPositive(height, 'height');
      if (fps !== undefined) seq.fps = assertPositive(fps, 'fps');
      changes.push({ op: patch.op, sequence_id: seq.id });
      summary.push(`Updated sequence ${seq.name}.`);
      break;
    }

    case 'sequence.delete': {
      if (graph.sequences.length <= 1) throw new PatchInvalidError('Cannot delete the only sequence in the project.', patch.op);
      const seq = getSequence(graph, patch.sequence_id);
      graph.sequences = graph.sequences.filter((s) => s.id !== seq.id);
      graph.caption_tracks = graph.caption_tracks.filter((c) => c.sequence_id !== seq.id);
      if (graph.active_sequence_id === seq.id) graph.active_sequence_id = graph.sequences[0]!.id;
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: seq.id });
      summary.push(`Deleted sequence ${seq.name}.`);
      break;
    }

    case 'sequence.activate': {
      const seq = getSequence(graph, patch.sequence_id);
      graph.active_sequence_id = seq.id;
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: seq.id });
      summary.push(`Activated sequence ${seq.name}.`);
      break;
    }

    case 'sequence.duplicate': {
      const orig = getSequence(graph, patch.sequence_id);
      const newSeqId = patch.id ?? `seq_${randomUUID().slice(0, 8)}`;
      if (graph.sequences.some((s) => s.id === newSeqId)) throw new PatchInvalidError(`Sequence id "${newSeqId}" already exists.`, patch.op);
      const newName = (patch.name ?? `${orig.name} _backup`).trim();
      if (!newName) throw new PatchInvalidError('Backup sequence name cannot be empty.', patch.op);
      const copy = cloneValue(orig);
      copy.id = newSeqId;
      copy.name = newName;
      copy.backup_of = orig.id;
      copy.created_at = nowIso();
      const idMap = new Map<string, string>();
      for (const track of copy.tracks) {
        const newTrackId = `trk_${randomUUID().slice(0, 8)}`;
        idMap.set(track.id, newTrackId);
        track.id = newTrackId;
        for (const clip of track.clips) {
          const newClipId = `clip_${randomUUID().slice(0, 8)}`;
          idMap.set(clip.id, newClipId);
          clip.id = newClipId;
          clip.track_id = newTrackId;
          clip.keyframes = clip.keyframes.map((k) => ({ ...k, id: `kf_${randomUUID().slice(0, 8)}` }));
          clip.effects = clip.effects.map((fx) => ({ ...fx, id: `fx_${randomUUID().slice(0, 8)}` }));
        }
      }
      for (const track of copy.tracks) {
        for (const clip of track.clips) {
          if (clip.linked_clip_ids) {
            clip.linked_clip_ids = clip.linked_clip_ids.map((id) => idMap.get(id) ?? id).filter((id) => idMap.has(id) || !orig.tracks.some((t) => t.clips.some((c) => c.id === id)));
          }
        }
      }
      copy.markers = copy.markers.map((m) => ({ ...m, id: `mrk_${randomUUID().slice(0, 8)}` }));
      copy.transitions = copy.transitions.map((t) => ({
        ...t,
        id: `trn_${randomUUID().slice(0, 8)}`,
        from_clip_id: idMap.get(t.from_clip_id) ?? t.from_clip_id,
        to_clip_id: idMap.get(t.to_clip_id) ?? t.to_clip_id,
      }));
      graph.sequences.push(copy);
      const origCaptions = graph.caption_tracks.find((c) => c.sequence_id === orig.id);
      if (origCaptions) {
        graph.caption_tracks.push({
          ...cloneValue(origCaptions),
          id: `cap_${randomUUID().slice(0, 8)}`,
          sequence_id: copy.id,
          cues: origCaptions.cues.map((cue) => ({ ...cue, id: `cue_${randomUUID().slice(0, 8)}` })),
        });
      }
      changes.push({ op: patch.op, sequence_id: copy.id, target_id: copy.id });
      summary.push(`Cloned sequence "${orig.name}" to backup "${copy.name}" (${copy.id}).`);
      break;
    }

    case 'sequence.set_in_out': {
      const seq = getSequence(graph, patch.sequence_id);
      const max = Math.max(seq.duration_sec, 0);
      const inPoint = patch.in_point_sec === undefined ? seq.in_point_sec : patch.in_point_sec;
      const outPoint = patch.out_point_sec === undefined ? seq.out_point_sec : patch.out_point_sec;
      if (inPoint !== null) {
        assertFiniteNumber(inPoint, 'in_point_sec');
        if (inPoint < 0 || (max > 0 && inPoint > max + EPS)) throw new PatchInvalidError('in_point_sec is outside the sequence.', patch.op);
      }
      if (outPoint !== null) {
        assertFiniteNumber(outPoint, 'out_point_sec');
        if (outPoint < 0 || (max > 0 && outPoint > max + EPS)) throw new PatchInvalidError('out_point_sec is outside the sequence.', patch.op);
      }
      if (inPoint !== null && outPoint !== null && inPoint >= outPoint) {
        throw new PatchInvalidError('in_point_sec must be earlier than out_point_sec.', patch.op);
      }
      seq.in_point_sec = inPoint;
      seq.out_point_sec = outPoint;
      changes.push({ op: patch.op, sequence_id: seq.id });
      summary.push(`Set in/out on ${seq.name}: in=${inPoint ?? 'none'}, out=${outPoint ?? 'none'}.`);
      break;
    }

    case 'track.add': {
      const seq = getSequence(graph, patch.sequence_id);
      const kind = validateTrackKind(patch.kind);
      const name = validateTrackName(patch.name);
      const id = patch.id ?? `trk_${randomUUID().slice(0, 8)}`;
      if (seq.tracks.some((t) => t.id === id)) throw new PatchInvalidError(`Track id "${id}" already exists.`, patch.op);
      let index = patch.index;
      if (index === undefined) {
        index = seq.tracks.reduce((m, t) => Math.max(m, t.index), -1) + 1;
      } else {
        assertFiniteNumber(index, 'index');
        for (const t of seq.tracks) if (t.index >= index) t.index += 1;
      }
      const track = baseTrack(id, name, kind, index);
      // Audio defaults are neutral unless it is an audio track.
      if (kind !== 'audio') {
        for (const key of ['highpass_hz', 'lowpass_hz', 'peq_gain_db', 'deesser', 'denoise_db', 'compressor_ratio', 'reverb_mix', 'delay_ms']) {
          track.properties[key] = 0;
        }
      }
      seq.tracks.push(track);
      seq.tracks.sort((a, b) => a.index - b.index);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: track.id });
      summary.push(`Added ${kind} track "${name}" (${track.id}).`);
      break;
    }

    case 'track.update': {
      const { seq, track } = findTrack(graph, patch.track_id, patch.sequence_id);
      const c = patch.changes;
      if (c.name !== undefined) track.name = validateTrackName(c.name);
      if (c.locked !== undefined) track.locked = Boolean(c.locked);
      if (c.muted !== undefined) track.muted = Boolean(c.muted);
      if (c.hidden !== undefined) track.hidden = Boolean(c.hidden);
      if (c.gain_db !== undefined) track.gain_db = assertFiniteNumber(c.gain_db, 'gain_db');
      if (c.pan !== undefined) {
        const pan = assertFiniteNumber(c.pan, 'pan');
        if (pan < -1 || pan > 1) throw new PatchInvalidError('pan must be within [-1, 1].', patch.op);
        track.pan = pan;
      }
      if (c.index !== undefined) track.index = assertFiniteNumber(c.index, 'index');
      if (c.properties) {
        for (const [key, value] of Object.entries(c.properties)) {
          assertProperty(key);
          track.properties[key] = cloneValue(value);
        }
        seq.tracks.sort((a, b) => a.index - b.index);
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: track.id });
      summary.push(`Updated track "${track.name}".`);
      break;
    }

    case 'track.remove': {
      const { seq, track } = findTrack(graph, patch.track_id, patch.sequence_id);
      if (track.clips.length > 0) {
        throw new PatchInvalidError(`Track "${track.name}" still has ${track.clips.length} clip(s). Remove or move them first.`, patch.op);
      }
      if (seq.tracks.length <= 1) throw new PatchInvalidError('Cannot remove the only track in a sequence.', patch.op);
      seq.tracks = seq.tracks.filter((t) => t.id !== track.id);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: track.id });
      summary.push(`Removed empty track "${track.name}".`);
      break;
    }

    case 'track.set_property': {
      const { seq, track } = findTrack(graph, patch.track_id, patch.sequence_id);
      const property = assertProperty(patch.property);
      track.properties[property] = cloneValue(patch.value);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: track.id });
      summary.push(`Set ${track.name}.${property} = ${JSON.stringify(patch.value)}.`);
      break;
    }

    case 'clip.add': {
      const seq = getSequence(graph, patch.sequence_id);
      const mediaKind = patch.clip.media_kind ?? (patch.track_id ? 'video' : 'video');
      let track: Track | undefined;
      if (patch.track_id) {
        track = seq.tracks.find((t) => t.id === patch.track_id);
        if (!track) throw new NotFoundError('track', patch.track_id);
      } else {
        track = defaultTrackFor(seq, mediaKind);
      }
      if (!track) {
        const kind: TrackKind = mediaKind === 'audio' ? 'audio' : mediaKind === 'title' || mediaKind === 'graphic' ? 'graphic' : 'video';
        track = baseTrack(`trk_${randomUUID().slice(0, 8)}`, kind === 'audio' ? 'A1' : kind === 'graphic' ? 'G1' : 'V1', kind, seq.tracks.length);
        seq.tracks.push(track);
      }
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const explicitId = patch.clip.id;
      if (explicitId && graph.sequences.some((s) => s.tracks.some((t) => t.clips.some((c) => c.id === explicitId)))) {
        throw new PatchInvalidError(`Clip id "${explicitId}" already exists.`, patch.op);
      }
      const id = explicitId ?? `clip_${randomUUID().slice(0, 8)}`;
      const clip = normalizeClipInput(patch.clip, id, track.id);
      ensureClipFitsTrack(clip, track);
      if (typeof clip.name !== 'string' || clip.name.trim() === '') throw new PatchInvalidError('Clip name is required.', patch.op);
      if (clip.start_sec < 0) throw new PatchInvalidError('clip.start_sec cannot be negative.', patch.op);
      if (clip.end_sec <= clip.start_sec) throw new PatchInvalidError('clip.end_sec must be greater than clip.start_sec.', patch.op);
      for (const [key, val] of Object.entries(clip.properties)) {
        assertProperty(key);
        if (key === 'speed' && (typeof val !== 'number' || val <= 0)) throw new PatchInvalidError('clip.properties.speed must be greater than 0.', patch.op);
      }
      track.clips.push(clip);
      track.clips.sort((a, b) => a.start_sec - b.start_sec);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Added clip "${clip.name}" to ${track.name} at ${clip.start_sec}s (${clip.id}).`);
      break;
    }

    case 'clip.update': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const c = patch.changes;
      const nextStart = c.start_sec ?? clip.start_sec;
      const nextEnd = c.end_sec ?? clip.end_sec;
      if (nextStart < 0) throw new PatchInvalidError('clip.start_sec cannot be negative.', patch.op);
      if (nextEnd <= nextStart) throw new PatchInvalidError('clip.end_sec must be greater than clip.start_sec.', patch.op);
      if (c.name !== undefined) {
        if (typeof c.name !== 'string' || c.name.trim() === '') throw new PatchInvalidError('Clip name cannot be empty.', patch.op);
        clip.name = c.name.trim();
      }
      if (c.media_path !== undefined) clip.media_path = c.media_path;
      if (c.media_kind !== undefined) clip.media_kind = c.media_kind;
      if (c.source_in_sec !== undefined) clip.source_in_sec = assertFiniteNumber(c.source_in_sec, 'source_in_sec');
      if (c.source_out_sec !== undefined) clip.source_out_sec = assertFiniteNumber(c.source_out_sec, 'source_out_sec');
      if (c.enabled !== undefined) clip.enabled = Boolean(c.enabled);
      let targetTrack = track;
      if (c.track_id !== undefined && c.track_id !== track.id) {
        targetTrack = seq.tracks.find((t) => t.id === c.track_id) ?? (() => { throw new NotFoundError('track', c.track_id!); })();
        if (targetTrack.locked) throw new PatchInvalidError(`Track "${targetTrack.name}" is locked.`, patch.op);
        ensureClipFitsTrack(clip, targetTrack);
        track.clips = track.clips.filter((x) => x.id !== clip.id);
        clip.track_id = targetTrack.id;
        targetTrack.clips.push(clip);
        targetTrack.clips.sort((a, b) => a.start_sec - b.start_sec);
      }
      clip.start_sec = nextStart;
      clip.end_sec = nextEnd;
      targetTrack.clips.sort((a, b) => a.start_sec - b.start_sec);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Updated clip "${clip.name}" (${clip.id}).`);
      break;
    }

    case 'clip.remove': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      applyClipRemove(seq, track, clip.id);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Removed clip "${clip.name}" (${clip.id}).`);
      break;
    }

    case 'clip.move': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const start = assertFiniteNumber(patch.start_sec, 'start_sec');
      if (start < 0) throw new PatchInvalidError('start_sec cannot be negative.', patch.op);
      let target = track;
      if (patch.track_id !== undefined && patch.track_id !== track.id) {
        target = seq.tracks.find((t) => t.id === patch.track_id) ?? (() => { throw new NotFoundError('track', patch.track_id!); })();
        if (target.locked) throw new PatchInvalidError(`Track "${target.name}" is locked.`, patch.op);
        ensureClipFitsTrack(clip, target);
        track.clips = track.clips.filter((c) => c.id !== clip.id);
        clip.track_id = target.id;
        target.clips.push(clip);
      }
      const duration = clip.end_sec - clip.start_sec;
      clip.start_sec = start;
      clip.end_sec = Number((start + duration).toFixed(6));
      target.clips.sort((a, b) => a.start_sec - b.start_sec);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Moved clip "${clip.name}" to ${start}s on ${target.name}.`);
      break;
    }

    case 'clip.trim': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const speed = clipSpeed(clip);
      const oldStart = clip.start_sec;
      const oldEnd = clip.end_sec;
      const oldSourceIn = clip.source_in_sec;
      const nextStart = patch.start_sec ?? oldStart;
      const nextEnd = patch.end_sec ?? oldEnd;
      if (nextStart < 0) throw new PatchInvalidError('start_sec cannot be negative.', patch.op);
      if (nextEnd <= nextStart) throw new PatchInvalidError('end_sec must be greater than start_sec.', patch.op);
      let nextSourceIn = patch.source_in_sec ?? oldSourceIn;
      if (patch.source_in_sec === undefined && patch.start_sec !== undefined) {
        nextSourceIn = oldSourceIn + (nextStart - oldStart) * speed;
      }
      let nextSourceOut = patch.source_out_sec;
      if (nextSourceOut === undefined && (patch.end_sec !== undefined || patch.start_sec !== undefined || patch.source_in_sec !== undefined)) {
        nextSourceOut = nextSourceIn + (nextEnd - nextStart) * speed;
      }
      if (nextSourceIn < 0) throw new PatchInvalidError('source_in_sec cannot be negative.', patch.op);
      clip.start_sec = nextStart;
      clip.end_sec = nextEnd;
      clip.source_in_sec = nextSourceIn;
      clip.source_out_sec = nextSourceOut ?? clip.source_out_sec;
      if (clip.source_out_sec < clip.source_in_sec) throw new PatchInvalidError('source_out_sec cannot be earlier than source_in_sec.', patch.op);
      track.clips.sort((a, b) => a.start_sec - b.start_sec);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Trimmed clip "${clip.name}" to [${nextStart}, ${nextEnd}]s.`);
      break;
    }

    case 'clip.split': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const t = assertFiniteNumber(patch.time_sec, 'time_sec');
      if (t <= clip.start_sec + EPS || t >= clip.end_sec - EPS) {
        throw new PatchInvalidError('Split time must fall strictly inside the clip.', patch.op);
      }
      const speed = clipSpeed(clip);
      const oldEnd = clip.end_sec;
      const oldSourceIn = clip.source_in_sec;
      const oldSourceOut = clip.source_out_sec;
      const localCut = t - clip.start_sec;
      const right: Clip = cloneValue(clip);
      right.id = `clip_${randomUUID().slice(0, 8)}`;
      right.name = `${clip.name} (2)`;
      right.start_sec = t;
      right.end_sec = oldEnd;
      right.source_in_sec = oldSourceIn + localCut * speed;
      right.source_out_sec = oldSourceOut;
      right.keyframes = clip.keyframes
        .filter((k) => k.time_sec >= localCut - EPS)
        .map((k) => ({ ...k, id: `kf_${randomUUID().slice(0, 8)}`, time_sec: Number((k.time_sec - localCut).toFixed(6)) }));
      right.effects = clip.effects.map((fx) => ({ ...fx, id: `fx_${randomUUID().slice(0, 8)}` }));
      clip.end_sec = t;
      clip.source_out_sec = oldSourceIn + localCut * speed;
      clip.keyframes = clip.keyframes.filter((k) => k.time_sec <= localCut + EPS);
      track.clips.push(right);
      track.clips.sort((a, b) => a.start_sec - b.start_sec);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: right.id });
      summary.push(`Split clip "${clip.name}" at ${t}s -> ${clip.id}, ${right.id}.`);
      break;
    }

    case 'clip.set_speed': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const speed = assertFiniteNumber(patch.speed, 'speed');
      if (speed < 0.05 || speed > 100) throw new PatchInvalidError('speed must be within [0.05, 100].', patch.op);
      clip.properties.speed = speed;
      const duration = clip.end_sec - clip.start_sec;
      if (patch.ripple) {
        const sourceDuration = clip.source_out_sec - clip.source_in_sec;
        clip.end_sec = Number((clip.start_sec + sourceDuration / speed).toFixed(6));
      } else {
        clip.source_out_sec = clip.source_in_sec + duration * speed;
      }
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Set speed ${speed}x on "${clip.name}"${patch.ripple ? ' with ripple' : ''}.`);
      break;
    }

    case 'clip.set_duration': {
      const { seq, track, clip } = findClip(graph, patch.clip_id);
      if (track.locked) throw new PatchInvalidError(`Track "${track.name}" is locked.`, patch.op);
      const duration = assertPositive(patch.duration_sec, 'duration_sec');
      clip.end_sec = Number((clip.start_sec + duration).toFixed(6));
      clip.source_out_sec = clip.source_in_sec + duration * clipSpeed(clip);
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Set duration ${duration}s on "${clip.name}".`);
      break;
    }

    case 'clip.ripple_delete': {
      const seq = getSequence(graph, patch.sequence_id);
      let start = patch.start_sec;
      let end = patch.end_sec;
      if (patch.clip_id) {
        const located = findClipInSequence(seq, patch.clip_id);
        if (located.track.locked) throw new PatchInvalidError(`Track "${located.track.name}" is locked.`, patch.op);
        start ??= located.clip.start_sec;
        end ??= located.clip.end_sec;
      }
      if (start === undefined || end === undefined) {
        throw new PatchInvalidError('clip.ripple_delete requires clip_id or both start_sec and end_sec.', patch.op);
      }
      assertFiniteNumber(start, 'start_sec');
      assertFiniteNumber(end, 'end_sec');
      if (start < 0 || end <= start) throw new PatchInvalidError('Ripple range must satisfy 0 <= start_sec < end_sec.', patch.op);
      const delta = end - start;
      let removed = 0;
      let adjusted = 0;
      for (const track of seq.tracks) {
        if (track.locked) continue;
        const kept: Clip[] = [];
        for (const clip of track.clips) {
          const s = clip.start_sec;
          const e = clip.end_sec;
          const speed = clipSpeed(clip);
          const touches = e > start + EPS && s < end - EPS;
          if (!touches) {
            if (s >= end - EPS) {
              clip.start_sec = Number((s - delta).toFixed(6));
              clip.end_sec = Number((e - delta).toFixed(6));
              adjusted += 1;
            }
            kept.push(clip);
            continue;
          }
          removed += 1;
          if (s >= start - EPS && e <= end + EPS) {
            // Fully inside the removed range.
            continue;
          }
          if (s < start - EPS && e > end + EPS) {
            // Straddles both boundaries: keep both sides closed up.
            clip.end_sec = Number((e - delta).toFixed(6));
            clip.source_out_sec = clip.source_in_sec + (clip.end_sec - s) * speed;
            clip.keyframes = clip.keyframes.map((k) => {
              const abs = s + k.time_sec;
              if (abs > start && abs < end) {
                return { ...k, time_sec: Number((start - s).toFixed(6)) };
              }
              if (abs >= end) return { ...k, time_sec: Number((abs - delta - s).toFixed(6)) };
              return k;
            });
            kept.push(clip);
            continue;
          }
          if (s < start - EPS) {
            // Overlaps the left boundary only.
            clip.end_sec = start;
            clip.source_out_sec = clip.source_in_sec + (start - s) * speed;
            clip.keyframes = clip.keyframes.filter((k) => s + k.time_sec <= start + EPS);
            kept.push(clip);
            continue;
          }
          // Overlaps the right boundary (starts inside the range, ends after it).
          const cutLocal = end - s;
          clip.start_sec = start;
          clip.end_sec = Number((e - delta).toFixed(6));
          clip.source_in_sec = clip.source_in_sec + cutLocal * speed;
          clip.keyframes = clip.keyframes
            .filter((k) => k.time_sec >= cutLocal - EPS)
            .map((k) => ({ ...k, time_sec: Number((k.time_sec - cutLocal).toFixed(6)) }));
          kept.push(clip);
        }
        track.clips = kept.sort((a, b) => a.start_sec - b.start_sec);
      }
      seq.duration_sec = sequenceDuration(seq);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Ripple deleted [${start}, ${end}]s on ${seq.name}; ${removed} clip(s) affected, ${adjusted} shifted.`);
      break;
    }

    case 'clip.link_proxy': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      if (typeof patch.proxy_path !== 'string' || patch.proxy_path.trim() === '') {
        throw new PatchInvalidError('proxy_path must be a non-empty string.', patch.op);
      }
      clip.proxy_path = patch.proxy_path;
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Linked proxy for "${clip.name}": ${patch.proxy_path}.`);
      break;
    }

    case 'clip.set_property': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      if (property === 'speed' && (typeof patch.value !== 'number' || patch.value <= 0)) {
        throw new PatchInvalidError('speed must be a number greater than 0.', patch.op);
      }
      clip.properties[property] = cloneValue(patch.value);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Set ${clip.name}.${property} = ${JSON.stringify(patch.value)}.`);
      break;
    }

    case 'clip.nudge_property': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      const delta = assertFiniteNumber(patch.delta, 'delta');
      const current = clip.properties[property];
      const base = typeof current === 'number' && Number.isFinite(current) ? current : 0;
      const min = patch.min ?? -Infinity;
      const max = patch.max ?? Infinity;
      const next = clamp(base + delta, min, max);
      clip.properties[property] = Number(next.toFixed(6));
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Nudged ${clip.name}.${property}: ${base} -> ${clip.properties[property]}.`);
      break;
    }

    case 'clip.reset_property': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      delete clip.properties[property];
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: clip.id });
      summary.push(`Reset ${clip.name}.${property}.`);
      break;
    }

    case 'clip.add_effect': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      if (!patch.effect || typeof patch.effect.type !== 'string' || patch.effect.type.trim() === '') {
        throw new PatchInvalidError('effect.type is required.', patch.op);
      }
      const id = patch.effect.id ?? `fx_${randomUUID().slice(0, 8)}`;
      clip.effects.push({
        id,
        type: patch.effect.type.trim(),
        enabled: patch.effect.enabled ?? true,
        params: patch.effect.params ? cloneValue(patch.effect.params) : {},
      });
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: id });
      summary.push(`Added effect ${patch.effect.type} to "${clip.name}".`);
      break;
    }

    case 'clip.remove_effect': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const before = clip.effects.length;
      clip.effects = clip.effects.filter((fx) => fx.id !== patch.effect_id);
      if (clip.effects.length === before) throw new NotFoundError('effect', patch.effect_id);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.effect_id });
      summary.push(`Removed effect ${patch.effect_id} from "${clip.name}".`);
      break;
    }

    case 'keyframe.set': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      const time = assertFiniteNumber(patch.time_sec, 'time_sec');
      const dur = clip.end_sec - clip.start_sec;
      if (time < -EPS || time > dur + 1e-4) {
        throw new PatchInvalidError(`Keyframe time ${time}s is outside clip duration [0, ${dur}]s (clip-local seconds).`, patch.op);
      }
      const interpolation: Interpolation = patch.interpolation ?? 'linear';
      if (!['linear', 'hold', 'bezier', 'spring'].includes(interpolation)) {
        throw new PatchInvalidError(`Invalid interpolation "${String(interpolation)}".`, patch.op);
      }
      const easing = normalizeEasing(patch.easing);
      const existing = clip.keyframes.find((k) => k.property === property && Math.abs(k.time_sec - time) <= 1e-4);
      if (existing) {
        existing.value = cloneValue(patch.value);
        existing.interpolation = interpolation;
        if (easing) existing.easing = easing; else delete existing.easing;
        if (patch.spring) existing.spring = { ...patch.spring };
        changes.push({ op: patch.op, sequence_id: seq.id, target_id: existing.id });
        summary.push(`Updated keyframe ${property}@${time}s on "${clip.name}".`);
      } else {
        const kf: Clip['keyframes'][number] = {
          id: `kf_${randomUUID().slice(0, 8)}`,
          property,
          time_sec: Number(Math.max(0, time).toFixed(6)),
          value: cloneValue(patch.value),
          interpolation,
          ...(easing ? { easing } : {}),
          ...(patch.spring ? { spring: { ...patch.spring } } : {}),
        };
        clip.keyframes.push(kf);
        clip.keyframes.sort((a, b) => (a.property === b.property ? a.time_sec - b.time_sec : a.property.localeCompare(b.property)));
        changes.push({ op: patch.op, sequence_id: seq.id, target_id: kf.id });
        summary.push(`Added keyframe ${property}@${kf.time_sec}s on "${clip.name}".`);
      }
      break;
    }

    case 'keyframe.remove': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const before = clip.keyframes.length;
      if (patch.keyframe_id) {
        clip.keyframes = clip.keyframes.filter((k) => k.id !== patch.keyframe_id);
        if (clip.keyframes.length === before) throw new NotFoundError('keyframe', patch.keyframe_id);
      } else {
        if (!patch.property) throw new PatchInvalidError('keyframe.remove requires keyframe_id or property.', patch.op);
        const property = assertProperty(patch.property);
        if (patch.time_sec !== undefined) {
          assertFiniteNumber(patch.time_sec, 'time_sec');
          clip.keyframes = clip.keyframes.filter((k) => !(k.property === property && Math.abs(k.time_sec - patch.time_sec!) <= 1e-4));
        } else {
          clip.keyframes = clip.keyframes.filter((k) => k.property !== property);
        }
        if (clip.keyframes.length === before) throw new NotFoundError('keyframe', `${property}${patch.time_sec !== undefined ? `@${patch.time_sec}s` : ''}`);
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Removed ${before - clip.keyframes.length} keyframe(s) from "${clip.name}".`);
      break;
    }

    case 'keyframe.clear': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const before = clip.keyframes.length;
      if (patch.property) {
        const property = assertProperty(patch.property);
        clip.keyframes = clip.keyframes.filter((k) => k.property !== property);
      } else {
        clip.keyframes = [];
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Cleared ${before - clip.keyframes.length} keyframe(s) on "${clip.name}".`);
      break;
    }

    case 'keyframe.shift': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const delta = assertFiniteNumber(patch.delta_sec, 'delta_sec');
      const dur = clip.end_sec - clip.start_sec;
      const targets = clip.keyframes.filter((k) => !patch.property || k.property === patch.property);
      if (patch.property) assertProperty(patch.property);
      if (targets.length === 0) throw new NotFoundError('keyframe', patch.property ?? 'any property');
      for (const k of targets) {
        const next = Number((k.time_sec + delta).toFixed(6));
        if (next < -EPS || next > dur + 1e-4) {
          throw new PatchInvalidError(`Shifting keyframe ${k.property}@${k.time_sec}s by ${delta}s leaves the clip duration.`, patch.op);
        }
        k.time_sec = Math.max(0, next);
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Shifted ${targets.length} keyframe(s) by ${delta}s on "${clip.name}".`);
      break;
    }

    case 'keyframe.scale_values': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      const factor = assertFiniteNumber(patch.factor, 'factor');
      const offset = patch.offset ?? 0;
      assertFiniteNumber(offset, 'offset');
      const targets = clip.keyframes.filter((k) => k.property === property);
      if (targets.length === 0) throw new NotFoundError('keyframe', property);
      for (const k of targets) {
        if (typeof k.value !== 'number') throw new PatchInvalidError(`Keyframe ${property}@${k.time_sec}s is not numeric.`, patch.op);
        k.value = Number((k.value * factor + offset).toFixed(6));
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Scaled ${targets.length} keyframe value(s) for ${property} by ${factor} + ${offset}.`);
      break;
    }

    case 'keyframe.ease': {
      const { seq, clip } = findClip(graph, patch.clip_id);
      const property = assertProperty(patch.property);
      if (!['linear', 'hold', 'bezier', 'spring'].includes(patch.interpolation)) {
        throw new PatchInvalidError(`Invalid interpolation "${String(patch.interpolation)}".`, patch.op);
      }
      const easing = normalizeEasing(patch.easing);
      const targets = clip.keyframes.filter((k) => k.property === property);
      if (targets.length === 0) throw new NotFoundError('keyframe', property);
      for (const k of targets) {
        k.interpolation = patch.interpolation;
        if (easing) k.easing = easing;
        else if (patch.interpolation !== 'bezier') delete k.easing;
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.clip_id });
      summary.push(`Set ${patch.interpolation} easing on ${targets.length} keyframe(s) for ${property}.`);
      break;
    }

    case 'marker.add': {
      const seq = getSequence(graph, patch.sequence_id);
      const time = assertFiniteNumber(patch.marker.time_sec, 'marker.time_sec');
      if (time < 0) throw new PatchInvalidError('marker.time_sec cannot be negative.', patch.op);
      if (typeof patch.marker.name !== 'string' || patch.marker.name.trim() === '') throw new PatchInvalidError('marker.name is required.', patch.op);
      const id = patch.marker.id ?? `mrk_${randomUUID().slice(0, 8)}`;
      if (seq.markers.some((m) => m.id === id)) throw new PatchInvalidError(`Marker id "${id}" already exists.`, patch.op);
      seq.markers.push({
        id,
        time_sec: time,
        name: patch.marker.name.trim(),
        ...(patch.marker.comment !== undefined ? { comment: patch.marker.comment } : {}),
        ...(patch.marker.color !== undefined ? { color: patch.marker.color } : {}),
        ...(patch.marker.duration_sec !== undefined ? { duration_sec: assertPositive(patch.marker.duration_sec, 'marker.duration_sec') } : {}),
      });
      seq.markers.sort((a, b) => a.time_sec - b.time_sec);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: id });
      summary.push(`Added marker "${patch.marker.name}" at ${time}s.`);
      break;
    }

    case 'marker.remove': {
      const seq = getSequence(graph, patch.sequence_id);
      const before = seq.markers.length;
      seq.markers = seq.markers.filter((m) => m.id !== patch.marker_id);
      if (seq.markers.length === before) throw new NotFoundError('marker', patch.marker_id);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.marker_id });
      summary.push(`Removed marker ${patch.marker_id}.`);
      break;
    }

    case 'transition.apply': {
      const seq = getSequence(graph, patch.sequence_id);
      const from = findClipInSequence(seq, patch.from_clip_id);
      let to: LocatedClip | undefined;
      if (patch.to_clip_id) {
        to = findClipInSequence(seq, patch.to_clip_id);
      } else {
        const candidates = from.track.clips
          .filter((c) => c.id !== from.clip.id && c.start_sec >= from.clip.end_sec - EPS)
          .sort((a, b) => a.start_sec - b.start_sec);
        const nextClip = candidates[0];
        if (!nextClip) {
          throw new PatchInvalidError('No following clip was found for transition; provide to_clip_id.', patch.op);
        }
        to = { seq, track: from.track, clip: nextClip };
      }
      if (to.clip.id === from.clip.id) throw new PatchInvalidError('A transition needs two different clips.', patch.op);
      if (typeof patch.type !== 'string' || !/^[a-z][a-z0-9_]*$/.test(patch.type)) {
        throw new PatchInvalidError(`Invalid transition type "${String(patch.type)}".`, patch.op);
      }
      const duration = patch.duration_sec ?? 0.5;
      assertPositive(duration, 'duration_sec');
      const start = patch.start_sec ?? to.clip.start_sec;
      assertFiniteNumber(start, 'start_sec');
      if (start < 0) throw new PatchInvalidError('start_sec cannot be negative.', patch.op);
      const existing = seq.transitions.find((t) => t.from_clip_id === from.clip.id && t.to_clip_id === to.clip.id);
      let transition: Transition;
      if (existing) {
        existing.type = patch.type;
        existing.duration_sec = duration;
        existing.start_sec = start;
        existing.params = patch.params ? cloneValue(patch.params) : {};
        transition = existing;
      } else {
        transition = {
          id: `trn_${randomUUID().slice(0, 8)}`,
          type: patch.type,
          from_clip_id: from.clip.id,
          to_clip_id: to.clip.id,
          start_sec: start,
          duration_sec: duration,
          params: patch.params ? cloneValue(patch.params) : {},
        };
        seq.transitions.push(transition);
      }
      seq.transitions.sort((a, b) => a.start_sec - b.start_sec);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: transition.id });
      summary.push(`Applied transition ${patch.type} (${duration}s) between ${from.clip.name} and ${to.clip.name}.`);
      break;
    }

    case 'transition.remove': {
      const seq = getSequence(graph, patch.sequence_id);
      const before = seq.transitions.length;
      seq.transitions = seq.transitions.filter((t) => t.id !== patch.transition_id);
      if (seq.transitions.length === before) throw new NotFoundError('transition', patch.transition_id);
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: patch.transition_id });
      summary.push(`Removed transition ${patch.transition_id}.`);
      break;
    }

    case 'caption.replace': {
      const seq = getSequence(graph, patch.sequence_id);
      if (!Array.isArray(patch.cues)) throw new PatchInvalidError('caption.replace requires a cues array.', patch.op);
      const cues = patch.cues.map((cue, index) => {
        if (typeof cue.text !== 'string' || cue.text.trim() === '') throw new PatchInvalidError(`Cue ${index + 1} text is required.`, patch.op);
        const s = assertFiniteNumber(cue.start_sec, 'cue.start_sec');
        const e = assertFiniteNumber(cue.end_sec, 'cue.end_sec');
        if (s < 0) throw new PatchInvalidError(`Cue ${index + 1} start_sec cannot be negative.`, patch.op);
        if (e <= s) throw new PatchInvalidError(`Cue ${index + 1} end_sec must be greater than start_sec.`, patch.op);
        return { id: cue.id ?? `cue_${randomUUID().slice(0, 8)}`, start_sec: s, end_sec: e, text: cue.text.trim(), ...(cue.speaker ? { speaker: cue.speaker } : {}) };
      });
      if (new Set(cues.map((c) => c.id)).size !== cues.length) throw new PatchInvalidError('Caption cue ids must be unique.', patch.op);
      let track = graph.caption_tracks.find((c) => c.sequence_id === seq.id);
      if (track) {
        track.cues = cues;
        if (patch.name) track.name = patch.name;
        if (patch.language) track.language = patch.language;
      } else {
        track = {
          id: `cap_${randomUUID().slice(0, 8)}`,
          sequence_id: seq.id,
          name: patch.name ?? 'Captions',
          language: patch.language ?? 'en',
          cues,
        };
        graph.caption_tracks.push(track);
      }
      changes.push({ op: patch.op, sequence_id: seq.id, target_id: track.id });
      summary.push(`Replaced captions on ${seq.name} with ${cues.length} cue(s).`);
      break;
    }

    case 'caption.style': {
      const allowed = new Set(Object.keys(DEFAULT_CAPTION_STYLE));
      if (!patch.changes || typeof patch.changes !== 'object') throw new PatchInvalidError('caption.style requires changes.', patch.op);
      for (const [key, value] of Object.entries(patch.changes)) {
        if (!allowed.has(key)) throw new PatchInvalidError(`Unknown caption style property "${key}".`, patch.op);
        if (typeof value === 'number' && !Number.isFinite(value)) throw new PatchInvalidError(`caption_style.${key} must be finite.`, patch.op);
        (graph.caption_style as Record<string, string | number | boolean>)[key] = value as string | number | boolean;
      }
      changes.push({ op: patch.op });
      summary.push(`Updated caption style: ${Object.keys(patch.changes).join(', ') || 'none'}.`);
      break;
    }

    case 'media.relink': {
      if (typeof patch.old_path !== 'string' || typeof patch.new_path !== 'string' || patch.old_path.trim() === '' || patch.new_path.trim() === '') {
        throw new PatchInvalidError('media.relink requires old_path and new_path.', patch.op);
      }
      let count = 0;
      for (const seq of graph.sequences) {
        for (const track of seq.tracks) {
          for (const clip of track.clips) {
            if (clip.media_path === patch.old_path) {
              clip.media_path = patch.new_path;
              count += 1;
            }
          }
        }
      }
      if (count === 0) throw new NotFoundError('media_path', patch.old_path);
      changes.push({ op: patch.op, target_id: patch.old_path });
      summary.push(`Relinked ${count} clip(s): ${patch.old_path} -> ${patch.new_path}.`);
      break;
    }

    default: {
      const neverOp: never = patch;
      throw new PatchInvalidError(`Unsupported patch operation: ${JSON.stringify(neverOp)}`);
    }
  }

  return { changes, summary };
}

function applyPatches(graph: ProjectGraph, patches: EditorPatch[]): MutationOutcome {
  const allChanges: AppliedChange[] = [];
  const allSummary: string[] = [];
  for (const patch of patches) {
    if (!patch || typeof patch !== 'object' || typeof (patch as { op?: unknown }).op !== 'string') {
      throw new PatchInvalidError('Each patch must be an object with an "op" string.');
    }
    const outcome = applyOnePatch(graph, patch);
    allChanges.push(...outcome.changes);
    allSummary.push(...outcome.summary);
  }
  return { changes: allChanges, summary: allSummary };
}

function entryInfo(entry: StoredEntry): CheckpointInfo {
  const { graph: _graph, ...info } = entry;
  return info;
}

function emptyStore(graph: ProjectGraph): LocalStoreFile {
  return {
    schema_version: '1.0',
    graph,
    undo_stack: [],
    redo_stack: [],
    named_checkpoints: [],
    idempotency: {},
    next_checkpoint_number: 1,
  };
}

/**
 * File-backed (or in-memory) EditorAdapter used for local-first work and tests.
 * Every mutating applyPatch creates an undo checkpoint. Revision numbers increase
 * monotonically and are required for optimistic concurrency control.
 */
export class LocalEditorAdapter implements EditorAdapter {
  readonly kind = 'local';
  private readonly filePath: string | null;
  private readonly autoCheckpoint: boolean;
  private readonly maxHistory: number;
  private readonly initialGraph?: ProjectGraph;
  private store: LocalStoreFile | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: LocalEditorAdapterOptions = {}) {
    this.filePath = options.filePath ?? null;
    this.autoCheckpoint = options.autoCheckpoint ?? true;
    this.maxHistory = options.maxHistory ?? MAX_HISTORY_DEFAULT;
    this.initialGraph = options.initialGraph;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureLoaded(): Promise<LocalStoreFile> {
    if (this.store) return this.store;
    if (this.filePath) {
      const existing = await readJsonFile<LocalStoreFile | null>(this.filePath, null);
      if (existing) {
        if (existing.schema_version !== '1.0' || !existing.graph || !Array.isArray(existing.undo_stack)) {
          throw new VizpexError('STORE_CORRUPT', `Project store at ${this.filePath} is not a valid Vizpex store.`);
        }
        this.store = existing;
        return existing;
      }
      if (await pathExists(this.filePath)) {
        throw new VizpexError('STORE_CORRUPT', `Project store at ${this.filePath} could not be parsed as JSON.`);
      }
    }
    const graph = this.initialGraph ? deepClone(this.initialGraph) : createEmptyProjectGraph();
    this.store = emptyStore(graph);
    if (this.filePath) await writeJsonAtomic(this.filePath, this.store);
    return this.store;
  }

  private async save(): Promise<void> {
    if (this.filePath && this.store) await writeJsonAtomic(this.filePath, this.store);
  }

  private checkRevision(store: LocalStoreFile, expectedRevision: number | undefined): void {
    if (expectedRevision !== undefined && expectedRevision !== store.graph.revision) {
      throw new RevisionConflictError(expectedRevision, store.graph.revision);
    }
  }

  private makeEntry(store: LocalStoreFile, label: string, kind: StoredEntry['kind'], operation?: string): StoredEntry {
    const seq = store.next_checkpoint_number++;
    return {
      id: `ckpt_${String(seq).padStart(6, '0')}_${randomUUID().slice(0, 6)}`,
      label,
      created_at: nowIso(),
      revision: store.graph.revision,
      ...(operation ? { operation } : {}),
      kind,
      graph: deepClone(store.graph),
    };
  }

  private cleanupIdempotency(store: LocalStoreFile): void {
    const cutoff = Date.now() - 3_600_000;
    const entries = Object.entries(store.idempotency).filter(([, rec]) => rec.at >= cutoff);
    entries.sort((a, b) => b[1].at - a[1].at);
    store.idempotency = Object.fromEntries(entries.slice(0, 200));
  }

  async getProjectGraph(): Promise<ProjectGraph> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return deepClone(store.graph);
    });
  }

  async getRevision(): Promise<number> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return store.graph.revision;
    });
  }

  async health(): Promise<AdapterHealth> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return {
        ok: true,
        backend: this.filePath ? `local-file:${this.filePath}` : 'local-memory',
        project_id: store.graph.project_id,
        project_name: store.graph.name,
        revision: store.graph.revision,
      };
    });
  }

  async applyPatch(patch: EditorPatch | EditorPatch[], options: ApplyPatchOptions = {}): Promise<ApplyPatchResult> {
    const patches = Array.isArray(patch) ? patch : [patch];
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.cleanupIdempotency(store);
      const fingerprint = sha256Hex(JSON.stringify({ patches, source: options.source ?? null }));
      if (options.idempotencyKey) {
        const prior = store.idempotency[options.idempotencyKey];
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            throw new VizpexError('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used with different arguments.', {
              details: { idempotency_key: options.idempotencyKey },
            });
          }
          return { ...deepClone(prior.result), replayed: true };
        }
      }
      this.checkRevision(store, options.expectedRevision);
      if (patches.length === 0) throw new PatchInvalidError('At least one patch is required.');
      const working = deepClone(store.graph);
      const outcome = applyPatches(working, patches);
      working.revision = store.graph.revision + 1;
      working.updated_at = nowIso();

      const entry = this.makeEntry(store, `Before: ${patches.map((p) => p.op).join(', ')}`, 'auto', patches[0]?.op);
      if (this.autoCheckpoint) {
        store.undo_stack.push(entry);
        if (store.undo_stack.length > this.maxHistory) store.undo_stack.splice(0, store.undo_stack.length - this.maxHistory);
        store.redo_stack = [];
      }
      store.graph = working;
      const result: ApplyPatchResult = {
        ok: true,
        revision: working.revision,
        project_id: working.project_id,
        applied: patches.length,
        operations: patches.map((p) => p.op),
        changes: outcome.changes,
      };
      if (options.idempotencyKey) {
        store.idempotency[options.idempotencyKey] = { fingerprint, at: Date.now(), result: deepClone(result) };
        this.cleanupIdempotency(store);
      }
      await this.save();
      return result;
    });
  }

  async dryRun(patch: EditorPatch | EditorPatch[], options: { expectedRevision?: number } = {}): Promise<DryRunResult> {
    const patches = Array.isArray(patch) ? patch : [patch];
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.checkRevision(store, options.expectedRevision);
      if (patches.length === 0) throw new PatchInvalidError('At least one patch is required.');
      const working = deepClone(store.graph);
      const outcome = applyPatches(working, patches);
      return {
        ok: true,
        revision: store.graph.revision,
        would_change: outcome.changes.length > 0,
        applied: patches.length,
        operations: patches.map((p) => p.op),
        summary: outcome.summary,
        preview: working,
      };
    });
  }

  async createCheckpoint(label?: string, options: { expectedRevision?: number } = {}): Promise<CheckpointInfo> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.checkRevision(store, options.expectedRevision);
      const entry = this.makeEntry(store, label?.trim() || 'Manual checkpoint', 'manual');
      store.named_checkpoints.push(entry);
      if (store.named_checkpoints.length > this.maxHistory) {
        store.named_checkpoints.splice(0, store.named_checkpoints.length - this.maxHistory);
      }
      await this.save();
      return entryInfo(entry);
    });
  }

  async listCheckpoints(): Promise<CheckpointInfo[]> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return [...store.named_checkpoints, ...store.undo_stack, ...store.redo_stack]
        .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id.localeCompare(a.id)))
        .map(entryInfo);
    });
  }

  async rollback(checkpointId: string, options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.checkRevision(store, options.expectedRevision);
      const pools = [store.named_checkpoints, store.undo_stack, store.redo_stack];
      let found: StoredEntry | undefined;
      for (const pool of pools) found ??= pool.find((e) => e.id === checkpointId);
      if (!found) throw new NotFoundError('checkpoint', checkpointId);
      const current = store.graph;
      const redo = this.makeEntry(store, `Before rollback to ${checkpointId}`, 'redo');
      store.redo_stack.push(redo);
      if (store.redo_stack.length > this.maxHistory) store.redo_stack.splice(0, store.redo_stack.length - this.maxHistory);
      const restored = deepClone(found.graph);
      restored.revision = current.revision + 1;
      restored.updated_at = nowIso();
      store.graph = restored;
      await this.save();
      return {
        ok: true,
        revision: restored.revision,
        project_id: restored.project_id,
        restored_from: found.label,
        checkpoint_id: found.id,
      };
    });
  }

  async undo(options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.checkRevision(store, options.expectedRevision);
      const entry = store.undo_stack.pop();
      if (!entry) throw new VizpexError('NO_CHECKPOINT', 'Nothing to undo: the undo stack is empty.');
      const current = store.graph;
      const redo = this.makeEntry(store, `Redo: ${entry.label}`, 'redo');
      store.redo_stack.push(redo);
      if (store.redo_stack.length > this.maxHistory) store.redo_stack.splice(0, store.redo_stack.length - this.maxHistory);
      const restored = deepClone(entry.graph);
      restored.revision = current.revision + 1;
      restored.updated_at = nowIso();
      store.graph = restored;
      await this.save();
      return {
        ok: true,
        revision: restored.revision,
        project_id: restored.project_id,
        restored_from: entry.label,
        checkpoint_id: entry.id,
      };
    });
  }

  async redo(options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      this.checkRevision(store, options.expectedRevision);
      const entry = store.redo_stack.pop();
      if (!entry) throw new VizpexError('NO_CHECKPOINT', 'Nothing to redo: the redo stack is empty.');
      const current = store.graph;
      const undoEntry = this.makeEntry(store, `Undo redo: ${entry.label}`, 'auto');
      store.undo_stack.push(undoEntry);
      if (store.undo_stack.length > this.maxHistory) store.undo_stack.splice(0, store.undo_stack.length - this.maxHistory);
      const restored = deepClone(entry.graph);
      restored.revision = current.revision + 1;
      restored.updated_at = nowIso();
      store.graph = restored;
      await this.save();
      return {
        ok: true,
        revision: restored.revision,
        project_id: restored.project_id,
        restored_from: entry.label,
        checkpoint_id: entry.id,
      };
    });
  }
}
