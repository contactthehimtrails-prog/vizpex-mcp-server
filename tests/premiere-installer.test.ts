import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir, removeTempDir, runCommand } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

describe('Premiere panel installer', () => {
  it.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')(
    'installs and safely updates a recognized panel, preserving a backup',
    async () => {
      const home = await makeTempDir('vizpex-cep-install-');
      dirs.push(home);
      const appdata = join(home, 'AppData', 'Roaming');
      await mkdir(appdata, { recursive: true });
      const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: appdata };
      const installer = resolve('scripts/install-premiere-panel.mjs');
      const run = () => runCommand(process.execPath, [installer, '--skip-debug'], { env });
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
      await writeFile(join(destination, 'panel.js'), 'custom previous panel');
      const second = await run();
      expect(second.code, second.stderr).toBe(0);
      expect(second.stdout).toContain('Previous installation backed up');
      expect(await readFile(sentinel, 'utf8')).toBe('do not overwrite');
      expect(await readFile(join(destination, 'panel.js'), 'utf8')).toContain('VIZPEX_STATUS');
      const backups = join(home, '.vizpex-mcp', 'panel-backups');
      const entries = await readdir(backups);
      expect(entries).toHaveLength(1);
      expect(await readFile(join(backups, entries[0]!, 'panel.js'), 'utf8')).toBe('custom previous panel');
      await writeFile(join(destination, 'CSXS', 'manifest.xml'), '<other-extension/>');
      const refused = await run();
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('not a recognized Vizpex panel');
      expect(await readFile(join(destination, 'CSXS', 'manifest.xml'), 'utf8')).toBe('<other-extension/>');
    },
  );
});
