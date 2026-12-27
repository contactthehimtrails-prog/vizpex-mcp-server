import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCommand } from './helpers.js';

describe('Panel chat helper', () => {
  it('rejects invalid input without leaking the key or contacting a provider', async () => {
    const result = await runCommand(process.execPath, [resolve('scripts/panel-chat.mjs')], {
      input: JSON.stringify({ provider: 'openai', model: '../invalid', apiKey: 'secret-for-test', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, code: 'AI_MODEL_INVALID' });
    expect(result.stdout + result.stderr).not.toContain('secret-for-test');
  });
});
