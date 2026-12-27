import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalEditorAdapter } from '../src/adapter/local-adapter.js';
import { FFmpegRunner } from '../src/media/ffmpeg-runner.js';
import { RefCloneManager } from '../src/workflows/refclone.js';
import { makeTempDir, removeTempDir } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

async function fixture() {
  const dir = await makeTempDir('vizpex-ref-review-');
  dirs.push(dir);
  const manager = new RefCloneManager({ stateDir: dir, ffmpeg: new FFmpegRunner(), pythonPath: 'python3', scriptsDir: dir });
  await mkdir(manager.sessionsDir, { recursive: true });
  const reference = join(dir, 'reference.mp4');
  await writeFile(reference, 'synthetic fixture');
  const session: any = {
    schema_version: '2.0', workflow: 'reference-clone-master', workflow_version: 2,
    id: 'rc_test', name: 'Test', goal: '', status: 'in_progress', phase: 'B',
    phase_a: {
      width: 1080, height: 1920, fps: 30, duration_sec: 2, reference_path: reference,
      beats: [{ beat: 'hook', start_sec: 0, end_sec: 2 }],
      transcript: { available: false, segments: [] },
    },
    phase_b: {
      applied: false,
      items: [
        { block: 'shot', shot_index: 1, start_sec: 0, end_sec: 1, beat: 'hook' },
        { block: 'shot', shot_index: 2, start_sec: 1, end_sec: 2, beat: 'hook' },
        { block: 'transition', shot_index: 2, start_sec: 1, end_sec: 1.3, reason: 'suggested zoomin' },
      ],
      remotion_render_queue: [],
    },
    phase_c: { passes: [], required_passes: 3, timestamps_per_pass: 6, latest_diff_sheet: null },
  };
  manager.get = async () => structuredClone(session);
  return { manager, adapter: new LocalEditorAdapter() };
}

describe('Reference workflow safety', () => {
  it('does not mutate before explicit confirmation that the reference itself will be used', async () => {
    const { manager, adapter } = await fixture();
    await expect(manager.applyPlan('rc_test', { adapter, expectedRevision: 1, idempotencyKey: 'test' }))
      .rejects.toMatchObject({ code: 'REFERENCE_ASSEMBLY_CONFIRMATION_REQUIRED' });
    expect((await adapter.getProjectGraph()).revision).toBe(1);
  });

  it('leaves heuristic transitions out unless explicitly requested', async () => {
    const { manager, adapter } = await fixture();
    const result = await manager.applyPlan('rc_test', {
      adapter, expectedRevision: 1, idempotencyKey: 'test', confirmReferenceAssembly: true,
    });
    expect(result.patches.filter((patch) => patch.op === 'clip.add')).toHaveLength(2);
    expect(result.patches.some((patch) => patch.op === 'transition.apply')).toBe(false);
    expect(result.graph.sequences.find((sequence) => sequence.id === result.sequence_id)?.transitions).toHaveLength(0);
  });

  it('adds suggested transitions only when explicitly opted in', async () => {
    const { manager, adapter } = await fixture();
    const result = await manager.applyPlan('rc_test', {
      adapter, expectedRevision: 1, idempotencyKey: 'test', confirmReferenceAssembly: true, includeSuggestedTransitions: true,
    });
    expect(result.patches.filter((patch) => patch.op === 'transition.apply')).toHaveLength(1);
  });

  it('rejects overlapping or out-of-bounds plan ranges before mutation', async () => {
    const { manager, adapter } = await fixture();
    const get = manager.get.bind(manager);
    manager.get = async (id) => {
      const session = await get(id);
      session.phase_b!.items[1]!.start_sec = 0.5;
      return session;
    };
    await expect(manager.applyPlan('rc_test', {
      adapter, expectedRevision: 1, idempotencyKey: 'test', confirmReferenceAssembly: true,
    })).rejects.toMatchObject({ code: 'REFCLONE_PLAN_INVALID' });
    expect((await adapter.getProjectGraph()).revision).toBe(1);
  });

  it('treats an applied edit with a missing target readback as uncertain', async () => {
    const { manager, adapter } = await fixture();
    let calls = 0;
    const wrapper: any = {
      kind: 'test',
      getProjectGraph: async () => {
        const graph = await adapter.getProjectGraph();
        calls += 1;
        return calls === 1 ? graph : { ...graph, sequences: graph.sequences.filter((sequence) => sequence.id !== 'seq_rc_test') };
      },
      getRevision: () => adapter.getRevision(),
      applyPatch: (...args: Parameters<typeof adapter.applyPatch>) => adapter.applyPatch(...args),
      rollback: (...args: Parameters<typeof adapter.rollback>) => adapter.rollback(...args),
    };
    await expect(manager.applyPlan('rc_test', {
      adapter: wrapper, expectedRevision: 1, idempotencyKey: 'test', confirmReferenceAssembly: true,
    })).rejects.toMatchObject({ code: 'HOST_RECOVERY_REQUIRED', uncertain: true });
    expect((await adapter.getProjectGraph()).revision).toBe(2);
  });

  it('treats a source range mismatch after apply as uncertain', async () => {
    const { manager, adapter } = await fixture();
    let calls = 0;
    const wrapper: any = {
      kind: 'test',
      getProjectGraph: async () => {
        const graph = await adapter.getProjectGraph();
        calls += 1;
        if (calls > 1) {
          const sequence = graph.sequences.find((item) => item.id === 'seq_rc_test')!;
          const clip = sequence.tracks.flatMap((track) => track.clips)[0]!;
          clip.source_in_sec += 0.5;
        }
        return graph;
      },
      getRevision: () => adapter.getRevision(),
      applyPatch: (...args: Parameters<typeof adapter.applyPatch>) => adapter.applyPatch(...args),
      rollback: (...args: Parameters<typeof adapter.rollback>) => adapter.rollback(...args),
    };
    await expect(manager.applyPlan('rc_test', {
      adapter: wrapper, expectedRevision: 1, idempotencyKey: 'test', confirmReferenceAssembly: true,
    })).rejects.toMatchObject({ code: 'HOST_RECOVERY_REQUIRED', uncertain: true });
  });
});
