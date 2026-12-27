import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalEditorAdapter } from '../src/adapter/local-adapter.js';
import { FFmpegRunner } from '../src/media/ffmpeg-runner.js';
import { RefCloneManager } from '../src/workflows/refclone.js';
import { ffmpegBinary, ffprobeBinary, hasFfmpeg, makeTempDir, pythonBinary, removeTempDir, runCommand } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await removeTempDir(dir); });

describe('Reference workflow with synthetic video', () => {
  it('analyzes, reviews, assembles locally and produces three comparison sheets', async (context) => {
    if (!(await hasFfmpeg())) context.skip();
    const dir = await makeTempDir('vizpex-ref-e2e-');
    dirs.push(dir);
    const input = join(dir, 'synthetic-reference.mp4');
    const generated = await runCommand(ffmpegBinary(), [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=red:s=64x64:r=10:d=1',
      '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=10:d=1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]',
      '-map', '[out]', '-c:v', 'mpeg4', input,
    ]);
    expect(generated.code, generated.stderr).toBe(0);
    const manager = new RefCloneManager({
      stateDir: dir,
      ffmpeg: new FFmpegRunner({ ffmpegPath: ffmpegBinary(), ffprobePath: ffprobeBinary() }),
      pythonPath: pythonBinary(),
      scriptsDir: resolve('scripts'),
    });
    const created = await manager.create({ reference_path: input, goal: 'Synthetic test' });
    const analyzed = await manager.analyze(created.id, { deep: false, paletteSamples: 2 });
    expect(analyzed.phase_a?.duration_sec).toBeGreaterThan(1);
    const planned = await manager.plan(created.id);
    expect(planned.phase_b?.items.some((item) => item.block === 'shot')).toBe(true);
    const adapter = new LocalEditorAdapter();
    const assembled = await manager.applyPlan(created.id, {
      adapter, expectedRevision: 1, idempotencyKey: 'synthetic-review', confirmReferenceAssembly: true,
    });
    expect(assembled.applied.revision).toBe(2);
    expect(assembled.patches.some((patch) => patch.op === 'transition.apply')).toBe(false);
    for (let pass = 1; pass <= 3; pass += 1) {
      const result = await manager.diffPass(created.id, { outputVideo: input });
      expect(result.passes_completed).toBe(pass);
      expect(result.pass.rows).toHaveLength(6);
      expect((await stat(result.pass.diff_sheet_path)).size).toBeGreaterThan(0);
    }
    expect((await manager.get(created.id)).status).toBe('complete');
  }, 90_000);
});
