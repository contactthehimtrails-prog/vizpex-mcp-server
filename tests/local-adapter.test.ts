import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalEditorAdapter } from '../src/adapter/local-adapter.js';
import { PatchInvalidError, NotFoundError, RevisionConflictError } from '../src/adapter/errors.js';
import { DEFAULT_CAPTION_STYLE, type Clip, type EditorPatch, type ProjectGraph, type Sequence, type Track } from '../src/adapter/types.js';
import { makeTempDir, removeTempDir } from './helpers.js';

interface Fixture {
  adapter: LocalEditorAdapter;
  seqId: string;
  v1: string;
  g1: string;
  a1: string;
}

async function setup(): Promise<Fixture> {
  const adapter = new LocalEditorAdapter();
  const graph = await adapter.getProjectGraph();
  const seq = graph.sequences[0]!;
  const byName = (name: string) => seq.tracks.find((t) => t.name === name)!.id;
  return { adapter, seqId: seq.id, v1: byName('V1'), g1: byName('G1'), a1: byName('A1') };
}

function clipAdd(id: string, name: string, start: number, end: number, extra: Partial<Extract<EditorPatch, { op: 'clip.add' }>['clip']> = {}): EditorPatch {
  return { op: 'clip.add', clip: { id, name, media_kind: 'video', start_sec: start, end_sec: end, ...extra } };
}

async function apply(adapter: LocalEditorAdapter, patch: EditorPatch | EditorPatch[], expectedRevision?: number) {
  const revision = expectedRevision ?? (await adapter.getRevision());
  return adapter.applyPatch(patch, { expectedRevision: revision });
}

async function getGraph(adapter: LocalEditorAdapter): Promise<ProjectGraph> {
  return adapter.getProjectGraph();
}

function findSequence(graph: ProjectGraph, id: string): Sequence {
  const seq = graph.sequences.find((s) => s.id === id);
  if (!seq) throw new Error(`missing sequence ${id}`);
  return seq;
}

function findTrack(seq: Sequence, id: string): Track {
  const track = seq.tracks.find((t) => t.id === id);
  if (!track) throw new Error(`missing track ${id}`);
  return track;
}

function findClip(seq: Sequence, id: string): Clip {
  for (const track of seq.tracks) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return clip;
  }
  throw new Error(`missing clip ${id}`);
}

describe('LocalEditorAdapter — projects, sequences and tracks', () => {
  it('starts with a revision-1 project, default tracks and default caption style', async () => {
    const { adapter, seqId, v1, g1, a1 } = await setup();
    const graph = await adapter.getProjectGraph();
    expect(graph.revision).toBe(1);
    expect(await adapter.getRevision()).toBe(1);
    expect(graph.schema_version).toBe('1.0');
    expect(graph.sequences).toHaveLength(1);
    expect(graph.active_sequence_id).toBe(seqId);
    const seq = findSequence(graph, seqId);
    expect(seq.tracks.map((t) => t.name)).toEqual(['G1', 'V1', 'A1']);
    expect(findTrack(seq, v1).kind).toBe('video');
    expect(findTrack(seq, a1).kind).toBe('audio');
    expect(findTrack(seq, g1).kind).toBe('graphic');
    expect(graph.caption_style).toEqual(DEFAULT_CAPTION_STYLE);
    expect(graph.caption_tracks).toEqual([]);
    const health = await adapter.health();
    expect(health).toMatchObject({ ok: true, backend: 'local-memory', revision: 1, project_id: graph.project_id });
    expect(adapter.kind).toBe('local');
  });

  it('creates, updates, activates, duplicates, sets in/out and deletes sequences', async () => {
    const { adapter, seqId } = await setup();
    const created = await apply(adapter, { op: 'sequence.create', id: 'seq_second', name: 'Second', width: 1920, height: 1080, fps: 25 });
    expect(created).toMatchObject({ ok: true, revision: 2, applied: 1, operations: ['sequence.create'] });
    let graph = await getGraph(adapter);
    expect(graph.sequences).toHaveLength(2);
    expect(graph.active_sequence_id).toBe('seq_second');
    expect(findSequence(graph, 'seq_second')).toMatchObject({ name: 'Second', width: 1920, height: 1080, fps: 25 });
    expect(findSequence(graph, 'seq_second').tracks.map((t) => t.name)).toEqual(['G1', 'V1', 'A1']);

    await apply(adapter, { op: 'sequence.update', sequence_id: 'seq_second', changes: { name: 'Renamed', fps: 30 } });
    await apply(adapter, { op: 'sequence.activate', sequence_id: seqId });
    graph = await getGraph(adapter);
    expect(graph.active_sequence_id).toBe(seqId);
    expect(findSequence(graph, 'seq_second')).toMatchObject({ name: 'Renamed', fps: 30 });

    await apply(adapter, { op: 'clip.add', sequence_id: seqId, clip: { id: 'clip_src', name: 'Source', start_sec: 0, end_sec: 4 } });
    await apply(adapter, { op: 'sequence.set_in_out', sequence_id: seqId, in_point_sec: 0.5, out_point_sec: 3 });
    graph = await getGraph(adapter);
    expect(findSequence(graph, seqId)).toMatchObject({ in_point_sec: 0.5, out_point_sec: 3 });
    await expect(apply(adapter, { op: 'sequence.set_in_out', sequence_id: seqId, in_point_sec: 3, out_point_sec: 1 })).rejects.toBeInstanceOf(PatchInvalidError);
    await expect(apply(adapter, { op: 'sequence.set_in_out', sequence_id: seqId, in_point_sec: 9 })).rejects.toThrow(/outside the sequence/);

    await apply(adapter, { op: 'sequence.duplicate', sequence_id: seqId, id: 'seq_backup', name: 'Backup' });
    graph = await getGraph(adapter);
    const backup = findSequence(graph, 'seq_backup');
    expect(backup.name).toBe('Backup');
    expect(backup.backup_of).toBe(seqId);
    expect(backup.tracks).toHaveLength(3);
    const backupClip = backup.tracks.flatMap((t) => t.clips)[0]!;
    expect(backupClip.id).not.toBe('clip_src');
    expect(backupClip.name).toBe('Source');

    await apply(adapter, { op: 'sequence.delete', sequence_id: 'seq_second' });
    graph = await getGraph(adapter);
    expect(graph.sequences.map((s) => s.id)).not.toContain('seq_second');
    await apply(adapter, { op: 'sequence.delete', sequence_id: 'seq_backup' });
    graph = await getGraph(adapter);
    await expect(apply(adapter, { op: 'sequence.delete', sequence_id: seqId })).rejects.toThrow(/only sequence/);
    await expect(apply(adapter, { op: 'sequence.activate', sequence_id: 'seq_missing' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(apply(adapter, { op: 'sequence.create', id: seqId, name: 'Duplicate id' })).rejects.toThrow(/already exists/);
  });

  it('adds, updates, configures and removes tracks while protecting non-empty tracks', async () => {
    const { adapter, seqId, v1 } = await setup();
    await apply(adapter, [
      { op: 'clip.add', sequence_id: seqId, clip: { id: 'clip_keep', name: 'Keep', start_sec: 0, end_sec: 2 } },
      { op: 'track.add', sequence_id: seqId, id: 'trk_v2', name: 'V2', kind: 'video', index: 3 },
    ]);
    let seq = findSequence(await getGraph(adapter), seqId);
    expect(findTrack(seq, 'trk_v2')).toMatchObject({ name: 'V2', kind: 'video', locked: false, muted: false, hidden: false, gain_db: 0 });

    await apply(adapter, [
      { op: 'track.update', track_id: 'trk_v2', changes: { name: 'Overlay', locked: true, hidden: true, muted: true, gain_db: -3, pan: -0.25, index: 4 } },
      { op: 'track.set_property', track_id: 'trk_v2', property: 'opacity', value: 0.5 },
    ]);
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findTrack(seq, 'trk_v2')).toMatchObject({ name: 'Overlay', locked: true, hidden: true, muted: true, gain_db: -3, pan: -0.25, index: 4 });
    expect(findTrack(seq, 'trk_v2').properties.opacity).toBe(0.5);
    expect(seq.tracks.map((t) => t.index)).toEqual([...seq.tracks.map((t) => t.index)].sort((a, b) => a - b));

    // Locked track rejects clip placement and updates.
    await expect(apply(adapter, { op: 'clip.add', sequence_id: seqId, track_id: 'trk_v2', clip: { id: 'clip_blocked', name: 'Blocked', start_sec: 0, end_sec: 1 } })).rejects.toThrow(/locked/);
    await apply(adapter, { op: 'track.update', track_id: 'trk_v2', changes: { locked: false } });

    // A track with clips cannot be removed.
    await expect(apply(adapter, { op: 'track.remove', track_id: v1 })).rejects.toThrow(/still has 1 clip/);
    await apply(adapter, { op: 'track.remove', track_id: 'trk_v2' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.tracks.some((t) => t.id === 'trk_v2')).toBe(false);

    // Last remaining track cannot be removed.
    const fresh = await setup();
    const freshSeq = findSequence(await getGraph(fresh.adapter), fresh.seqId);
    await apply(fresh.adapter, [
      { op: 'track.remove', track_id: fresh.g1 },
      { op: 'track.remove', track_id: fresh.a1 },
    ]);
    const onlyTrack = findSequence(await getGraph(fresh.adapter), fresh.seqId).tracks[0]!;
    expect(freshSeq.tracks).toHaveLength(3);
    await expect(apply(fresh.adapter, { op: 'track.remove', track_id: onlyTrack.id })).rejects.toThrow(/only track/);
    await expect(apply(adapter, { op: 'track.add', sequence_id: seqId, name: 'Bad', kind: 'hologram' as never })).rejects.toBeInstanceOf(PatchInvalidError);
  });

  it('updates project settings and rejects unknown settings', async () => {
    const { adapter } = await setup();
    const result = await apply(adapter, { op: 'project.update_settings', changes: { fps: 24, color_space: 'bt2020', audio_target_lufs: -14 } });
    expect(result.applied).toBe(1);
    const graph = await getGraph(adapter);
    expect(graph.settings).toMatchObject({ fps: 24, color_space: 'bt2020', audio_target_lufs: -14 });
    await expect(apply(adapter, { op: 'project.update_settings', changes: { unknown_setting: 1 } as never })).rejects.toThrow(/Unknown project setting/);
  });
});

describe('LocalEditorAdapter — clips', () => {
  it('adds video and audio clips, updates them, and computes sequence duration', async () => {
    const { adapter, seqId, a1, g1 } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'Clip A', 0, 3, { media_path: '/media/a.mp4', source_in_sec: 1, source_out_sec: 4, properties: { scale: 1.2, fit_mode: 'cover' } }),
      clipAdd('clip_b', 'Clip B', 3, 5, { media_kind: 'audio', media_path: '/media/b.wav' }),
      { op: 'clip.add', sequence_id: seqId, track_id: g1, clip: { id: 'clip_title', name: 'Title', media_kind: 'title', start_sec: 0.5, end_sec: 2 } },
    ]);
    let seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.duration_sec).toBe(5);
    const clipA = findClip(seq, 'clip_a');
    expect(clipA).toMatchObject({ name: 'Clip A', media_path: '/media/a.mp4', start_sec: 0, end_sec: 3, source_in_sec: 1, source_out_sec: 4, enabled: true });
    expect(clipA.properties).toMatchObject({ scale: 1.2, fit_mode: 'cover' });
    expect(findTrack(seq, a1).clips.map((c) => c.id)).toEqual(['clip_b']);
    expect(findTrack(seq, g1).clips.map((c) => c.id)).toEqual(['clip_title']);

    await apply(adapter, [
      { op: 'clip.update', clip_id: 'clip_a', changes: { name: 'Clip A renamed', end_sec: 2.5, enabled: false } },
      { op: 'clip.set_property', clip_id: 'clip_a', property: 'opacity', value: 0.5 },
      { op: 'clip.nudge_property', clip_id: 'clip_a', property: 'opacity', delta: 0.25, min: 0, max: 1 },
      { op: 'clip.nudge_property', clip_id: 'clip_a', property: 'opacity', delta: 5, min: 0, max: 1 },
      { op: 'clip.reset_property', clip_id: 'clip_a', property: 'opacity' },
    ]);
    seq = findSequence(await getGraph(adapter), seqId);
    const updated = findClip(seq, 'clip_a');
    expect(updated).toMatchObject({ name: 'Clip A renamed', end_sec: 2.5, enabled: false });
    expect(updated.properties.opacity).toBeUndefined();
    expect('opacity' in updated.properties).toBe(false);
    expect(seq.duration_sec).toBe(5);

    // Audio clip cannot go to a video track; video clip cannot go to an audio track.
    await expect(apply(adapter, { op: 'clip.update', clip_id: 'clip_b', changes: { track_id: g1 } })).rejects.toThrow(/must be placed on an audio track/);
    await expect(apply(adapter, { op: 'clip.update', clip_id: 'clip_b', changes: { media_kind: 'video', track_id: g1 } })).resolves.toMatchObject({ ok: true });
  });

  it('moves, trims, splits, retimes and ripple-deletes clips', async () => {
    const { adapter, seqId, v1 } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 4, { source_in_sec: 0, source_out_sec: 4 }),
      clipAdd('clip_b', 'B', 5, 7, { source_in_sec: 0, source_out_sec: 2 }),
    ]);

    let seq = findSequence(await getGraph(adapter), seqId);
    // trim: clip-local source times follow the timeline trim.
    await apply(adapter, { op: 'clip.trim', clip_id: 'clip_a', start_sec: 1, end_sec: 3.5 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_a')).toMatchObject({ start_sec: 1, end_sec: 3.5, source_in_sec: 1, source_out_sec: 3.5 });
    await expect(apply(adapter, { op: 'clip.trim', clip_id: 'clip_a', start_sec: 4, end_sec: 3 })).rejects.toBeInstanceOf(PatchInvalidError);

    // move
    await apply(adapter, { op: 'clip.move', clip_id: 'clip_b', start_sec: 4.5 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_b')).toMatchObject({ start_sec: 4.5, end_sec: 6.5 });
    expect(seq.duration_sec).toBe(6.5);
    await expect(apply(adapter, { op: 'clip.move', clip_id: 'clip_b', start_sec: -1 })).rejects.toThrow(/cannot be negative/);

    // split at absolute timeline time
    const split = await apply(adapter, { op: 'clip.split', clip_id: 'clip_a', time_sec: 2.25 });
    expect(split.changes.filter((c) => c.op === 'clip.split')).toHaveLength(2);
    seq = findSequence(await getGraph(adapter), seqId);
    const clips = findTrack(seq, v1).clips;
    expect(clips).toHaveLength(3);
    const left = clips.find((c) => c.id === 'clip_a')!;
    const right = clips.find((c) => c.name === 'A (2)')!;
    expect(left).toMatchObject({ start_sec: 1, end_sec: 2.25, source_out_sec: 2.25 });
    expect(right).toMatchObject({ start_sec: 2.25, end_sec: 3.5, source_in_sec: 2.25, source_out_sec: 3.5 });
    await expect(apply(adapter, { op: 'clip.split', clip_id: 'clip_a', time_sec: 1 })).rejects.toThrow(/strictly inside/);

    // speed without ripple keeps timeline duration and rescales source_out
    await apply(adapter, { op: 'clip.set_speed', clip_id: right.id, speed: 2 });
    seq = findSequence(await getGraph(adapter), seqId);
    const sped = findClip(seq, right.id);
    expect(sped.properties.speed).toBe(2);
    expect(sped.end_sec).toBe(3.5);
    expect(sped.source_out_sec).toBeCloseTo(2.25 + 1.25 * 2, 6);
    await expect(apply(adapter, { op: 'clip.set_speed', clip_id: right.id, speed: 0 })).rejects.toThrow(/within/);

    // set_duration scales source_out by speed (2x)
    await apply(adapter, { op: 'clip.set_duration', clip_id: right.id, duration_sec: 0.5 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, right.id)).toMatchObject({ start_sec: 2.25, end_sec: 2.75 });
    expect(findClip(seq, right.id).source_out_sec).toBeCloseTo(2.25 + 0.5 * 2, 6);

    // ripple delete [1.5, 3]: trims clip_a on its right edge, removes the retimed clip
    // (2.25-2.75 is fully inside the range) and shifts clip_b left by 1.5s.
    await apply(adapter, { op: 'clip.ripple_delete', sequence_id: seqId, start_sec: 1.5, end_sec: 3 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_a')).toMatchObject({ start_sec: 1, end_sec: 1.5, source_in_sec: 1, source_out_sec: 1.5 });
    expect(findTrack(seq, v1).clips.some((c) => c.id === right.id)).toBe(false);
    expect(findClip(seq, 'clip_b')).toMatchObject({ start_sec: 3.0, end_sec: 5.0 });
    expect(seq.duration_sec).toBe(5);

    // ripple delete by clip id removes clip_b and closes the gap.
    await apply(adapter, { op: 'clip.ripple_delete', sequence_id: seqId, clip_id: 'clip_b' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findTrack(seq, v1).clips.map((c) => c.id)).toEqual(['clip_a']);
    expect(seq.duration_sec).toBe(1.5);
    await expect(apply(adapter, { op: 'clip.ripple_delete', sequence_id: seqId, start_sec: 5, end_sec: 4 })).rejects.toThrow(/Ripple range/);
  });

  it('closes up a clip straddling the ripple range and drops fully contained clips', async () => {
    const { adapter, seqId, v1 } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 4, { source_in_sec: 0, source_out_sec: 4 }),
      clipAdd('clip_b', 'B', 4, 8, { source_in_sec: 0, source_out_sec: 4 }),
      clipAdd('clip_c', 'C', 8, 9),
    ]);
    await apply(adapter, [
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'opacity', time_sec: 0.5, value: 1 },
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'opacity', time_sec: 2.5, value: 0.5 },
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'opacity', time_sec: 3.5, value: 1 },
    ]);
    // [2, 3] sits inside clip_a: the clip closes up to [0, 3] and its keyframes after
    // the cut shift left by 1s; clip_b and clip_c shift left by 1s without source changes.
    await apply(adapter, { op: 'clip.ripple_delete', sequence_id: seqId, start_sec: 2, end_sec: 3 });
    let seq = findSequence(await getGraph(adapter), seqId);
    const a = findClip(seq, 'clip_a');
    const b = findClip(seq, 'clip_b');
    expect(a).toMatchObject({ start_sec: 0, end_sec: 3, source_in_sec: 0, source_out_sec: 3 });
    expect(a.keyframes.map((k) => [k.time_sec, k.value]).sort((x, y) => x[0]! - y[0]!)).toEqual([[0.5, 1], [2, 0.5], [2.5, 1]]);
    expect(b).toMatchObject({ start_sec: 3, end_sec: 7, source_in_sec: 0, source_out_sec: 4 });
    expect(findClip(seq, 'clip_c')).toMatchObject({ start_sec: 7, end_sec: 8 });
    expect(findTrack(seq, v1).clips).toHaveLength(3);
    expect(seq.duration_sec).toBe(8);

    // A clip fully inside the range is removed; a locked track is skipped.
    await apply(adapter, { op: 'clip.ripple_delete', sequence_id: seqId, start_sec: 7, end_sec: 8 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findTrack(seq, v1).clips.map((c) => c.id)).toEqual(['clip_a', 'clip_b']);
    expect(findClip(seq, 'clip_a')).toMatchObject({ start_sec: 0, end_sec: 3 });
    expect(seq.duration_sec).toBe(7);
  });

  it('links proxies, removes clips and cleans up transitions and linked ids', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 2, { linked_clip_ids: ['clip_b'] }),
      clipAdd('clip_b', 'B', 2, 4),
      { op: 'clip.link_proxy', clip_id: 'clip_b', proxy_path: '/proxies/b.mp4' },
      { op: 'transition.apply', from_clip_id: 'clip_a', to_clip_id: 'clip_b', type: 'fade', duration_sec: 0.4 },
    ]);
    let seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_b').proxy_path).toBe('/proxies/b.mp4');
    expect(seq.transitions).toHaveLength(1);

    await apply(adapter, { op: 'clip.remove', clip_id: 'clip_b' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.transitions).toEqual([]);
    expect(findClip(seq, 'clip_a').linked_clip_ids).toEqual([]);
    await expect(apply(adapter, { op: 'clip.remove', clip_id: 'clip_b' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(apply(adapter, { op: 'clip.add', sequence_id: seqId, clip: { id: 'clip_a', name: 'Dup', start_sec: 0, end_sec: 1 } })).rejects.toThrow(/already exists/);
    await expect(apply(adapter, { op: 'clip.link_proxy', clip_id: 'clip_a', proxy_path: '' })).rejects.toThrow(/non-empty/);
  });

  it('adds and removes clip effects', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 2),
      { op: 'clip.add_effect', clip_id: 'clip_a', effect: { type: 'gaussian_blur', params: { amount: 8 }, id: 'fx_blur' } },
      { op: 'clip.add_effect', clip_id: 'clip_a', effect: { type: 'glow', enabled: false } },
    ]);
    let seq = findSequence(await getGraph(adapter), seqId);
    const clip = findClip(seq, 'clip_a');
    expect(clip.effects).toHaveLength(2);
    expect(clip.effects[0]).toMatchObject({ id: 'fx_blur', type: 'gaussian_blur', enabled: true, params: { amount: 8 } });
    await apply(adapter, { op: 'clip.remove_effect', clip_id: 'clip_a', effect_id: 'fx_blur' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_a').effects.map((fx) => fx.type)).toEqual(['glow']);
    await expect(apply(adapter, { op: 'clip.remove_effect', clip_id: 'clip_a', effect_id: 'fx_blur' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(apply(adapter, { op: 'clip.add_effect', clip_id: 'clip_a', effect: { type: '' } })).rejects.toThrow(/effect.type is required/);
  });
});

describe('LocalEditorAdapter — keyframes, transitions, markers, captions, relink', () => {
  it('manages clip-local keyframes with easing, spring and value scaling', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, clipAdd('clip_a', 'A', 10, 14, { source_in_sec: 10, source_out_sec: 14 }));
    await apply(adapter, [
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'scale', time_sec: 0, value: 1, interpolation: 'spring', spring: { damping: 12, stiffness: 180 } },
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'scale', time_sec: 2, value: 1.5, interpolation: 'bezier', easing: 'ease-in-out' },
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'opacity', time_sec: 0.5, value: 0 },
      { op: 'keyframe.set', clip_id: 'clip_a', property: 'opacity', time_sec: 3.9, value: 1 },
    ]);
    let seq = findSequence(await getGraph(adapter), seqId);
    let clip = findClip(seq, 'clip_a');
    expect(clip.keyframes).toHaveLength(4);
    const scaleKf = clip.keyframes.find((k) => k.property === 'scale' && k.time_sec === 0)!;
    expect(scaleKf).toMatchObject({ value: 1, interpolation: 'spring', spring: { damping: 12, stiffness: 180 } });
    const bezierKf = clip.keyframes.find((k) => k.property === 'scale' && k.time_sec === 2)!;
    expect(bezierKf.interpolation).toBe('bezier');
    expect(bezierKf.easing).toEqual([0.42, 0, 0.58, 1]);

    // Upsert at the same (property, time) updates instead of duplicating.
    await apply(adapter, { op: 'keyframe.set', clip_id: 'clip_a', property: 'scale', time_sec: 2, value: 2, interpolation: 'linear' });
    seq = findSequence(await getGraph(adapter), seqId);
    clip = findClip(seq, 'clip_a');
    expect(clip.keyframes.filter((k) => k.property === 'scale')).toHaveLength(2);
    expect(clip.keyframes.find((k) => k.property === 'scale' && k.time_sec === 2)).toMatchObject({ value: 2, interpolation: 'linear' });

    // Out-of-bounds keyframe times use clip-local seconds.
    await expect(apply(adapter, { op: 'keyframe.set', clip_id: 'clip_a', property: 'scale', time_sec: 5, value: 1 })).rejects.toThrow(/clip-local/);
    await expect(apply(adapter, { op: 'keyframe.set', clip_id: 'clip_a', property: 'scale', time_sec: -1, value: 1 })).rejects.toThrow(/outside clip duration/);

    await apply(adapter, { op: 'keyframe.ease', clip_id: 'clip_a', property: 'opacity', interpolation: 'bezier', easing: 'back-out' });
    seq = findSequence(await getGraph(adapter), seqId);
    clip = findClip(seq, 'clip_a');
    for (const k of clip.keyframes.filter((k) => k.property === 'opacity')) {
      expect(k.interpolation).toBe('bezier');
      expect(k.easing).toEqual([0.34, 1.56, 0.64, 1]);
    }

    await apply(adapter, { op: 'keyframe.scale_values', clip_id: 'clip_a', property: 'opacity', factor: 0.5, offset: 0.1 });
    seq = findSequence(await getGraph(adapter), seqId);
    clip = findClip(seq, 'clip_a');
    expect(clip.keyframes.filter((k) => k.property === 'opacity').map((k) => k.value)).toEqual([0.1, 0.6]);

    await apply(adapter, { op: 'keyframe.shift', clip_id: 'clip_a', property: 'opacity', delta_sec: 0.05 });
    seq = findSequence(await getGraph(adapter), seqId);
    clip = findClip(seq, 'clip_a');
    expect(clip.keyframes.filter((k) => k.property === 'opacity').map((k) => k.time_sec)).toEqual([0.55, 3.95]);
    expect(clip.keyframes.filter((k) => k.property === 'scale').map((k) => k.time_sec)).toEqual([0, 2]);
    await expect(apply(adapter, { op: 'keyframe.shift', clip_id: 'clip_a', delta_sec: 1 })).rejects.toThrow(/leaves the clip duration/);

    // Remove single keyframe by time, then clear remaining property.
    await apply(adapter, { op: 'keyframe.remove', clip_id: 'clip_a', property: 'opacity', time_sec: 0.55 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_a').keyframes.filter((k) => k.property === 'opacity')).toHaveLength(1);
    const target = findClip(seq, 'clip_a').keyframes.find((k) => k.property === 'opacity')!;
    await apply(adapter, { op: 'keyframe.remove', clip_id: 'clip_a', keyframe_id: target.id });
    await expect(apply(adapter, { op: 'keyframe.remove', clip_id: 'clip_a', property: 'opacity' })).rejects.toBeInstanceOf(NotFoundError);
    await apply(adapter, { op: 'keyframe.clear', clip_id: 'clip_a', property: 'scale' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(findClip(seq, 'clip_a').keyframes).toEqual([]);
    await expect(apply(adapter, { op: 'keyframe.scale_values', clip_id: 'clip_a', property: 'scale', factor: 2 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(apply(adapter, { op: 'keyframe.ease', clip_id: 'clip_a', property: 'scale', interpolation: 'bogus' as never })).rejects.toBeInstanceOf(PatchInvalidError);
  });

  it('applies transitions between neighbouring clips, upserts them and removes them', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 2),
      clipAdd('clip_b', 'B', 2, 4),
      clipAdd('clip_c', 'C', 4, 6),
    ]);
    // Auto-resolve to_clip_id from the next clip on the track.
    const first = await apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_a', type: 'fade', duration_sec: 0.5 });
    const transitionId = first.changes[0]!.target_id!;
    let seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.transitions).toHaveLength(1);
    expect(seq.transitions[0]).toMatchObject({ id: transitionId, type: 'fade', from_clip_id: 'clip_a', to_clip_id: 'clip_b', start_sec: 2, duration_sec: 0.5, params: {} });

    // Upsert by (from, to).
    await apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_a', to_clip_id: 'clip_b', type: 'zoomin', duration_sec: 0.3, start_sec: 1.8, params: { strength: 0.5 } });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.transitions).toHaveLength(1);
    expect(seq.transitions[0]).toMatchObject({ id: transitionId, type: 'zoomin', duration_sec: 0.3, start_sec: 1.8, params: { strength: 0.5 } });

    await apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_b', to_clip_id: 'clip_c', type: 'wipeleft', duration_sec: 0.4 });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.transitions).toHaveLength(2);
    expect(seq.transitions.map((t) => t.start_sec)).toEqual([1.8, 4]);
    await expect(apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_c', type: 'fade' })).rejects.toThrow(/No following clip/);
    await expect(apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_a', to_clip_id: 'clip_a', type: 'fade' })).rejects.toThrow(/two different clips/);
    await expect(apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_a', to_clip_id: 'clip_b', type: 'Bad Type' })).rejects.toThrow(/Invalid transition type/);
    await expect(apply(adapter, { op: 'transition.apply', from_clip_id: 'clip_a', to_clip_id: 'clip_b', type: 'fade', duration_sec: 0 })).rejects.toThrow(/greater than 0/);

    await apply(adapter, { op: 'transition.remove', transition_id: transitionId });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.transitions.map((t) => t.type)).toEqual(['wipeleft']);
    await expect(apply(adapter, { op: 'transition.remove', transition_id: transitionId })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('adds and removes markers', async () => {
    const { adapter, seqId } = await setup();
    const result = await apply(adapter, [
      { op: 'marker.add', marker: { id: 'mrk_2', time_sec: 3, name: 'CTA', comment: 'Follow', color: '#3DDC97', duration_sec: 1.5 } },
      { op: 'marker.add', marker: { id: 'mrk_1', time_sec: 0, name: 'Hook' } },
    ]);
    expect(result.changes.map((c) => c.target_id)).toEqual(['mrk_2', 'mrk_1']);
    let seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.markers.map((m) => m.name)).toEqual(['Hook', 'CTA']);
    expect(seq.markers[1]).toMatchObject({ comment: 'Follow', color: '#3DDC97', duration_sec: 1.5 });
    await apply(adapter, { op: 'marker.remove', marker_id: 'mrk_1' });
    seq = findSequence(await getGraph(adapter), seqId);
    expect(seq.markers.map((m) => m.id)).toEqual(['mrk_2']);
    await expect(apply(adapter, { op: 'marker.add', marker: { time_sec: -1, name: 'Bad' } })).rejects.toThrow(/cannot be negative/);
    await expect(apply(adapter, { op: 'marker.add', marker: { time_sec: 1, name: ' ' } })).rejects.toThrow(/name is required/);
    await expect(apply(adapter, { op: 'marker.remove', marker_id: 'mrk_missing' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('replaces captions, updates caption style and relinks media paths', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, [
      clipAdd('clip_a', 'A', 0, 4, { media_path: '/old/a.mp4' }),
      clipAdd('clip_b', 'B', 4, 8, { media_path: '/old/b.mp4' }),
      {
        op: 'caption.replace',
        name: 'English',
        language: 'en',
        cues: [
          { id: 'cue_1', start_sec: 0, end_sec: 1.5, text: 'Hello there' },
          { start_sec: 1.6, end_sec: 3, text: 'General Kenobi', speaker: 'HOST' },
        ],
      },
    ]);
    let graph = await getGraph(adapter);
    expect(graph.caption_tracks).toHaveLength(1);
    expect(graph.caption_tracks[0]).toMatchObject({ sequence_id: seqId, name: 'English', language: 'en' });
    expect(graph.caption_tracks[0]!.cues).toHaveLength(2);
    expect(graph.caption_tracks[0]!.cues[1]).toMatchObject({ text: 'General Kenobi', speaker: 'HOST' });
    expect(graph.caption_tracks[0]!.cues[1]!.id).toMatch(/^cue_/);

    // Replacing with an empty array clears cues but keeps the track.
    await apply(adapter, { op: 'caption.replace', cues: [] });
    graph = await getGraph(adapter);
    expect(graph.caption_tracks[0]!.cues).toEqual([]);

    // Duplicate ids are rejected.
    await expect(
      apply(adapter, {
        op: 'caption.replace',
        cues: [
          { id: 'dup', start_sec: 0, end_sec: 1, text: 'One' },
          { id: 'dup', start_sec: 1, end_sec: 2, text: 'Two' },
        ],
      }),
    ).rejects.toThrow(/unique/);
    await expect(apply(adapter, { op: 'caption.replace', cues: [{ start_sec: 1, end_sec: 0.5, text: 'Bad' }] })).rejects.toThrow(/greater than start_sec/);

    await apply(adapter, { op: 'caption.style', changes: { font_size_px: 84, uppercase: false, active_word_color: '#FFE45C' } });
    graph = await getGraph(adapter);
    expect(graph.caption_style).toMatchObject({ font_size_px: 84, uppercase: false, active_word_color: '#FFE45C' });
    await expect(apply(adapter, { op: 'caption.style', changes: { not_a_style_key: 1 } as never })).rejects.toThrow(/Unknown caption style property/);

    await apply(adapter, { op: 'media.relink', old_path: '/old/a.mp4', new_path: '/new/a.mp4' });
    graph = await getGraph(adapter);
    const seq = findSequence(graph, seqId);
    expect(findClip(seq, 'clip_a').media_path).toBe('/new/a.mp4');
    expect(findClip(seq, 'clip_b').media_path).toBe('/old/b.mp4');
    await expect(apply(adapter, { op: 'media.relink', old_path: '/old/a.mp4', new_path: '/x.mp4' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('LocalEditorAdapter — safety, idempotency and history', () => {
  it('rejects stale revisions with REVISION_CONFLICT and leaves state untouched', async () => {
    const { adapter, seqId } = await setup();
    await apply(adapter, clipAdd('clip_a', 'A', 0, 2));
    await expect(apply(adapter, clipAdd('clip_b', 'B', 2, 4), 1)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
      details: { expected_revision: 1, actual_revision: 2 },
    });
    const error = await adapter.applyPatch(clipAdd('clip_b', 'B', 2, 4), { expectedRevision: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(RevisionConflictError);
    const graph = await getGraph(adapter);
    expect(graph.revision).toBe(2);
    expect(findSequence(graph, seqId).tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['clip_a']);
  });

  it('applies patch batches atomically and bumps the revision once', async () => {
    const { adapter, seqId } = await setup();
    const before = await getGraph(adapter);
    await expect(
      apply(adapter, [
        clipAdd('clip_ok', 'OK', 0, 2),
        { op: 'clip.add', clip: { id: 'clip_bad', name: 'Bad', start_sec: 5, end_sec: 1 } },
      ]),
    ).rejects.toBeInstanceOf(PatchInvalidError);
    const after = await getGraph(adapter);
    expect(after.revision).toBe(before.revision);
    expect(after.sequences[0]!.tracks.flatMap((t) => t.clips)).toEqual([]);

    const ok = await apply(adapter, [clipAdd('clip_a', 'A', 0, 2), clipAdd('clip_b', 'B', 2, 4)]);
    expect(ok).toMatchObject({ ok: true, applied: 2, operations: ['clip.add', 'clip.add'] });
    expect(ok.changes).toHaveLength(2);
    const graph = await getGraph(adapter);
    expect(graph.revision).toBe(before.revision + 1);
    expect(findSequence(graph, seqId).tracks.flatMap((t) => t.clips)).toHaveLength(2);
    await expect(adapter.applyPatch([], { expectedRevision: graph.revision })).rejects.toBeInstanceOf(PatchInvalidError);
  });

  it('replays identical retries with the same idempotency key and rejects key reuse', async () => {
    const { adapter, seqId } = await setup();
    const patch = clipAdd('clip_a', 'A', 0, 2);
    const first = await adapter.applyPatch(patch, { expectedRevision: 1, idempotencyKey: 'key-1', source: 'test' });
    expect(first).toMatchObject({ ok: true, revision: 2, applied: 1 });
    expect(first.replayed).toBeUndefined();

    // Exact replay (even though the revision has not moved since) returns the stored result.
    const replay = await adapter.applyPatch(patch, { expectedRevision: 1, idempotencyKey: 'key-1', source: 'test' });
    expect(replay).toMatchObject({ ok: true, revision: 2, applied: 1, replayed: true });
    expect((await getGraph(adapter)).revision).toBe(2);
    expect(findSequence(await getGraph(adapter), seqId).tracks.flatMap((t) => t.clips)).toHaveLength(1);

    // Same key with different arguments is rejected.
    await expect(adapter.applyPatch(clipAdd('clip_x', 'X', 0, 2), { expectedRevision: 1, idempotencyKey: 'key-1', source: 'test' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });

    // Different source is part of the fingerprint.
    await expect(adapter.applyPatch(patch, { expectedRevision: 1, idempotencyKey: 'key-1', source: 'other' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });

    // A later mutation moves the revision, but a late replay still returns the original stored result.
    await adapter.applyPatch(clipAdd('clip_b', 'B', 2, 4), { expectedRevision: 2, idempotencyKey: 'key-2', source: 'test' });
    const lateReplay = await adapter.applyPatch(patch, { expectedRevision: 1, idempotencyKey: 'key-1', source: 'test' });
    expect(lateReplay).toMatchObject({ revision: 2, replayed: true });
    expect((await getGraph(adapter)).revision).toBe(3);
  });

  it('supports dry runs without mutating state', async () => {
    const { adapter } = await setup();
    const result = await adapter.dryRun(
      [
        clipAdd('clip_a', 'A', 0, 2),
        { op: 'marker.add', marker: { time_sec: 1, name: 'Ping' } },
      ],
      { expectedRevision: 1 },
    );
    expect(result).toMatchObject({ ok: true, revision: 1, would_change: true, applied: 2, operations: ['clip.add', 'marker.add'] });
    expect(result.summary).toHaveLength(2);
    expect(result.preview.sequences[0]!.tracks.flatMap((t) => t.clips)).toHaveLength(1);
    expect(result.preview.revision).toBe(1);
    const graph = await getGraph(adapter);
    expect(graph.revision).toBe(1);
    expect(graph.sequences[0]!.tracks.flatMap((t) => t.clips)).toEqual([]);
    // Dry run honours revision and validation guards too.
    await expect(adapter.dryRun(clipAdd('clip_b', 'B', 0, 1), { expectedRevision: 9 })).rejects.toBeInstanceOf(RevisionConflictError);
    await expect(adapter.dryRun({ op: 'clip.move', clip_id: 'missing', start_sec: 0 }, { expectedRevision: 1 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(adapter.applyPatch([], { expectedRevision: 1 })).rejects.toThrow(/at least one/i);
  });

  it('supports manual checkpoints, undo, redo and rollback with revision-guarded reads', async () => {
    const { adapter, seqId } = await setup();
    const manual = await adapter.createCheckpoint('Before edits', { expectedRevision: 1 });
    expect(manual).toMatchObject({ label: 'Before edits', revision: 1, kind: 'manual' });
    expect(manual.id).toMatch(/^ckpt_\d{6}_[0-9a-f]{6}$/);

    await apply(adapter, clipAdd('clip_a', 'A', 0, 2));
    await apply(adapter, clipAdd('clip_b', 'B', 2, 4));
    await apply(adapter, clipAdd('clip_c', 'C', 4, 6));
    expect((await getGraph(adapter)).revision).toBe(4);

    // Undo removes the last clip and moves the revision forward.
    const undone = await adapter.undo({ expectedRevision: 4 });
    expect(undone).toMatchObject({ ok: true, revision: 5 });
    let graph = await getGraph(adapter);
    expect(graph.revision).toBe(5);
    expect(findSequence(graph, seqId).tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['clip_a', 'clip_b']);

    // Redo restores it.
    const redone = await adapter.redo({ expectedRevision: 5 });
    expect(redone.revision).toBe(6);
    graph = await getGraph(adapter);
    expect(findSequence(graph, seqId).tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['clip_a', 'clip_b', 'clip_c']);

    // A new mutation clears the redo stack.
    await adapter.undo({ expectedRevision: 6 });
    await apply(adapter, { op: 'marker.add', marker: { time_sec: 1, name: 'After undo' } });
    await expect(adapter.redo()).rejects.toMatchObject({ code: 'NO_CHECKPOINT' });

    // Rolling back to the manual checkpoint restores the empty timeline at a new revision.
    await expect(adapter.rollback(manual.id, { expectedRevision: 1 })).rejects.toBeInstanceOf(RevisionConflictError);
    const rolled = await adapter.rollback(manual.id, { expectedRevision: 8 });
    expect(rolled).toMatchObject({ ok: true, revision: 9, checkpoint_id: manual.id, restored_from: 'Before edits' });
    graph = await getGraph(adapter);
    expect(graph.revision).toBe(9);
    const seq = findSequence(graph, seqId);
    expect(seq.tracks.flatMap((t) => t.clips)).toEqual([]);
    expect(seq.markers).toEqual([]);
    await expect(adapter.rollback('ckp_missing')).rejects.toBeInstanceOf(NotFoundError);

    const checkpoints = await adapter.listCheckpoints();
    expect(checkpoints.some((c) => c.id === manual.id)).toBe(true);
    expect(checkpoints.every((c) => c.kind === 'auto' || c.kind === 'manual' || c.kind === 'redo')).toBe(true);
    await expect(adapter.createCheckpoint('Stale', { expectedRevision: 1 })).rejects.toBeInstanceOf(RevisionConflictError);

    // Undo after rollback restores the pre-rollback state.
    const postRollbackUndo = await adapter.undo({ expectedRevision: 9 });
    expect(postRollbackUndo.revision).toBe(10);
    graph = await getGraph(adapter);
    expect(findSequence(graph, seqId).tracks.flatMap((t) => t.clips)).toHaveLength(2);
    const empty = new LocalEditorAdapter({ autoCheckpoint: false });
    await apply(empty, clipAdd('clip_x', 'X', 0, 1));
    await expect(empty.undo()).rejects.toMatchObject({ code: 'NO_CHECKPOINT' });
  });

  it('persists state to disk, reloads it and rejects a corrupt store', async () => {
    const dir = await makeTempDir('vizpex-store-');
    try {
      const filePath = join(dir, 'nested', 'project.json');
      const first = new LocalEditorAdapter({ filePath });
      expect(await first.health()).toMatchObject({ ok: true, backend: `local-file:${filePath}` });
      const graph = await first.getProjectGraph();
      const seqId = graph.sequences[0]!.id;
      const checkpoint = await first.createCheckpoint('Persisted');
      await first.applyPatch(clipAdd('clip_a', 'A', 0, 2.5), { expectedRevision: 1 });
      await first.applyPatch(clipAdd('clip_b', 'B', 2.5, 5), { expectedRevision: 2, idempotencyKey: 'persisted-key' });

      const raw = JSON.parse(await readFile(filePath, 'utf8'));
      expect(raw).toMatchObject({ schema_version: '1.0' });
      expect(raw.graph.revision).toBe(3);
      expect(raw.undo_stack.length).toBeGreaterThanOrEqual(2);

      // A fresh adapter instance loads the same store.
      const second = new LocalEditorAdapter({ filePath });
      expect(await second.getRevision()).toBe(3);
      const reloaded = await second.getProjectGraph();
      expect(reloaded.project_id).toBe(graph.project_id);
      expect(findSequence(reloaded, seqId).tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['clip_a', 'clip_b']);
      expect((await second.listCheckpoints()).some((c) => c.id === checkpoint.id)).toBe(true);
      // Idempotency records survive a restart.
      const replay = await second.applyPatch(clipAdd('clip_b', 'B', 2.5, 5), { expectedRevision: 2, idempotencyKey: 'persisted-key' });
      expect(replay).toMatchObject({ revision: 3, replayed: true });
      // And undo works on the restored store.
      const undone = await second.undo({ expectedRevision: 3 });
      expect(undone.revision).toBe(4);
      expect((await second.getProjectGraph()).sequences[0]!.tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['clip_a']);

      await writeFile(filePath, '{"schema_version":"9.9"}', 'utf8');
      const corrupt = new LocalEditorAdapter({ filePath });
      await expect(corrupt.getProjectGraph()).rejects.toMatchObject({ code: 'STORE_CORRUPT' });

      const badJson = join(dir, 'broken.json');
      await mkdir(dir, { recursive: true });
      await writeFile(badJson, '{not json', 'utf8');
      await expect(new LocalEditorAdapter({ filePath: badJson }).getRevision()).rejects.toMatchObject({ code: 'STORE_CORRUPT' });
      // Reading a corrupt store never overwrites the file.
      expect(await readFile(badJson, 'utf8')).toBe('{not json');
    } finally {
      await removeTempDir(dir);
    }
  });
});
