import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir, removeTempDir, runCommand } from './helpers.js';

describe('Installed Premiere connector check', () => {
  it('fails closed when the connector is missing, without exposing environment secrets', async () => {
    const dir = await makeTempDir('vizpex-no-connector-');
    try {
      const result = await runCommand(process.execPath, [resolve('scripts/premiere-status.mjs')], {
        env: { ...process.env, PATH: dir, OPENAI_API_KEY: 'secret-for-test' },
        timeoutMs: 25_000,
      });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, code: 'PREMIERE_CHECK_FAILED' });
      expect(result.stdout + result.stderr).not.toContain('secret-for-test');
    } finally {
      await removeTempDir(dir);
    }
  });
});
