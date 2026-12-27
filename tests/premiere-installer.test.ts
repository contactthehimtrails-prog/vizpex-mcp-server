import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir, removeTempDir, runCommand } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

describe('Premiere panel installer', () => {
  it.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')(
    'installs in the current user profile and refuses to overwrite an existing panel',
    async () => {
      const home = await makeTempDir('vizpex-cep-install-');
      dirs.push(home);
      const appdata = join(home, 'AppData', 'Roaming');
      await mkdir(appdata, { recursive: true });
      const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: appdata };
      const installer = resolve('scripts/install-premiere-panel.mjs');
      const run = () => runCommand(process.execPath, [installer], { env });
      const parent = process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions')
        : join(appdata, 'Adobe', 'CEP', 'extensions');
      const destination = join(parent, 'com.vizpex.mcp');
      const first = await run();
      expect(first.code, first.stderr).toBe(0);
      expect(first.stdout).toContain('does not yet connect Vizpex MCP');
      expect(await readFile(join(destination, 'CSXS', 'manifest.xml'), 'utf8')).toContain('com.vizpex.mcp.panel');
      const sentinel = join(destination, 'preserve.txt');
      await writeFile(sentinel, 'do not overwrite');
      const second = await run();
      expect(second.code).toBe(1);
      expect(second.stderr).toContain('No files were overwritten');
      expect(await readFile(sentinel, 'utf8')).toBe('do not overwrite');
    },
  );
});
