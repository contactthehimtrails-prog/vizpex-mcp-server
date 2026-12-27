import { readFile, writeFile, unlink, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AssetLibrary } from '../src/assets/manifest.js';
import { ASSET_LEAF_FOLDERS, validateManifest } from '../src/assets/schema.js';
import { createGateway } from '../src/gateway/gateway.js';
import { ffmpegBinary, ffprobeBinary, hasFfmpeg, makeTempDir, parseJsonOutput, pythonBinary, removeTempDir, runCommand, testConfig } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await removeTempDir(dir); });

/** Synthetic non-musical impulse sound for peak detection. */
function impulseWav(): Buffer {
  const sampleRate = 8000;
  const samples = sampleRate;
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(sampleRate, 24); data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(samples * 2, 40);
  data.writeInt16LE(30000, 44 + Math.round(sampleRate * 0.4) * 2);
  return data;
}

describe('Asset pipeline with real local media', () => {
  it('scaffolds, indexes, probes and searches an actual SFX and video', async (context) => {
    if (!(await hasFfmpeg())) context.skip();
    const root = await makeTempDir('vizpex-asset-e2e-');
    dirs.push(root);
    const setup = await runCommand(pythonBinary(), [resolve('scripts/setup_folders.py'), '--root', root, '--json']);
    expect(setup.code, setup.stderr).toBe(0);
    expect(parseJsonOutput(setup.stdout).ok).toBe(true);

    await writeFile(join(root, '02_SFX', 'impacts', 'test-impact.wav'), impulseWav());
    const videoPath = join(root, '01_BRoll', 'broll_tech', 'test-grid.mp4');
    const video = await runCommand(ffmpegBinary(), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=64x64:r=5:d=1', '-c:v', 'mpeg4', videoPath]);
    expect(video.code, video.stderr).toBe(0);

    const ingest = await runCommand(pythonBinary(), [resolve('scripts/ingest_and_index.py'), '--root', root, '--ffmpeg', ffmpegBinary(), '--ffprobe', ffprobeBinary(), '--json']);
    expect(ingest.code, ingest.stderr).toBe(0);
    expect(parseJsonOutput(ingest.stdout).ok).toBe(true);
    const library = await AssetLibrary.load({ assetRoot: root, catalogPath: resolve('assets-schema/catalog.json') });
    expect(library.isLoaded).toBe(true);
    expect(library.entries).toHaveLength(2);
    expect(ASSET_LEAF_FOLDERS).toHaveLength(30);
    const sfx = library.search({ query: 'test impact', kind: 'sfx' });
    expect(sfx.total).toBe(1);
    expect(sfx.hits[0]!.entry.audio?.peak_offset_sec).toBeTypeOf('number');
    expect(sfx.hits[0]!.entry.audio!.peak_offset_sec!).toBeGreaterThanOrEqual(0);
    expect(library.search({ query: 'test grid', kind: 'broll' }).total).toBe(1);
    const missingPeak = new AssetLibrary({
      assetRoot: root,
      manifest: { ...library.rawManifest, entries: [{ ...sfx.hits[0]!.entry, audio: null }] },
    });
    expect(missingPeak.search({ kind: 'sfx', peak_near_sec: 1 }).total).toBe(0);
    const manifest = JSON.parse(await readFile(join(root, 'assets_manifest.json'), 'utf8'));
    expect(manifest.schema_version).toBe('2.0');

    const malformed = structuredClone(manifest);
    malformed.entries[0].rel_path = '../../outside.wav';
    expect(validateManifest(malformed)).toMatchObject({ valid: false });
    expect(validateManifest(malformed).errors.join(' ')).toContain('safe relative path');
    const duplicate = structuredClone(manifest);
    const repeated = structuredClone(duplicate.entries[0]);
    repeated.id = 'asset_duplicate_for_test';
    repeated.rel_path = repeated.rel_path.replace(/\//g, '\\');
    duplicate.entries.push(repeated);
    expect(validateManifest(duplicate).errors.join(' ')).toContain('duplicated');

    const gateway = createGateway(testConfig(root, { VIZPEX_ASSET_ROOT: root }));
    const entry = sfx.hits[0]!.entry;
    const placed = await gateway.invokeTool({
      tool: 'vizpex.assets.sfx_place_aligned',
      arguments: { sfx_id: entry.id, target_sec: 1, expected_revision: 1 },
    });
    expect(placed).toMatchObject({ ok: true, revision: 2, asset_id: entry.id });
    expect(placed.peak_error_ms).toBe(0);

    // A stale manifest must not place changed audio using obsolete peak metadata.
    const sfxPath = join(root, entry.rel_path);
    const changed = Buffer.from(impulseWav());
    changed.writeInt16LE(29999, 44);
    await writeFile(sfxPath, changed);
    const stale = await gateway.invokeTool({
      tool: 'vizpex.assets.sfx_place_aligned',
      arguments: { sfx_id: entry.id, target_sec: 2, expected_revision: 2 },
    });
    expect(stale).toMatchObject({ ok: false, code: 'ASSET_CHANGED' });
    expect(await gateway.adapter.getRevision()).toBe(2);

    if (process.platform !== 'win32') {
      const outside = await makeTempDir('vizpex-asset-outside-');
      dirs.push(outside);
      const external = join(outside, 'outside.wav');
      await writeFile(external, impulseWav());
      await unlink(sfxPath);
      await symlink(external, sfxPath);
      const escaped = await gateway.invokeTool({
        tool: 'vizpex.assets.sfx_place_aligned',
        arguments: { sfx_id: entry.id, target_sec: 2, expected_revision: 2 },
      });
      expect(escaped).toMatchObject({ ok: false, code: 'ASSET_PATH_OUTSIDE_LIBRARY' });
      expect(await gateway.adapter.getRevision()).toBe(2);
      const reingest = await runCommand(pythonBinary(), [resolve('scripts/ingest_and_index.py'), '--root', root, '--ffmpeg', ffmpegBinary(), '--ffprobe', ffprobeBinary(), '--json']);
      expect(reingest.code, reingest.stderr).toBe(0);
      const refreshed = await AssetLibrary.load({ assetRoot: root });
      expect(refreshed.entries.some((item) => item.id === entry.id)).toBe(false);
    }
  }, 60_000);
});
