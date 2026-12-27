import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Repository integrity', () => {
  it('does not ignore the required asset source modules', () => {
    for (const file of ['src/assets/index.ts', 'src/assets/manifest.ts', 'src/assets/schema.ts']) {
      expect(existsSync(resolve(file)), file).toBe(true);
      // --no-index checks ignore rules even after the files become tracked.
      const check = spawnSync('git', ['check-ignore', '--no-index', '--quiet', file], { cwd: process.cwd() });
      expect(check.status, `${file} must not be ignored by git`).toBe(1);
    }
  });
});
