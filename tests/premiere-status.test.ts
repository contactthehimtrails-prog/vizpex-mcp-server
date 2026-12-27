import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir, removeTempDir, runCommand } from './helpers.js';
import { isVerifiedReadOnlyConnection } from '../scripts/premiere-status-validation.mjs';

describe('Installed Premiere connector check', () => {
  it('accepts only a successful explicitly non-mutating first-run receipt', () => {
    const ready = {
      schemaVersion: 'premiere-pro-mcp.first-run.v1',
      overall: 'ready',
      safeCheck: { readOnly: true, mutatesProject: false },
    };
    expect(isVerifiedReadOnlyConnection({ ok: true, data: ready })).toBe(true);
    expect(isVerifiedReadOnlyConnection(ready)).toBe(true);
    expect(isVerifiedReadOnlyConnection({ ok: false, data: ready })).toBe(false);
    expect(isVerifiedReadOnlyConnection({ ...ready, safeCheck: {} })).toBe(false);
    expect(isVerifiedReadOnlyConnection({ ...ready, safeCheck: { readOnly: true, mutatesProject: true } })).toBe(false);
    expect(isVerifiedReadOnlyConnection({ ...ready, overall: 'not_ready' })).toBe(false);
  });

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

  it('fails closed for sequence inspection when the connector is missing', async () => {
    const dir = await makeTempDir('vizpex-no-inspection-');
    try {
      const result = await runCommand(process.execPath, [resolve('scripts/premiere-sequence.mjs')], {
        env: { ...process.env, PATH: dir, OPENAI_API_KEY: 'secret-for-test' },
        timeoutMs: 25_000,
      });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, code: 'PREMIERE_INSPECTION_FAILED' });
      expect(result.stdout + result.stderr).not.toContain('secret-for-test');
    } finally {
      await removeTempDir(dir);
    }
  });
});
