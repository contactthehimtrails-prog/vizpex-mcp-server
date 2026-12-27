#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, lstat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'premiere-panel');
const home = homedir();
const parent = process.platform === 'darwin'
  ? join(home, 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions')
  : process.platform === 'win32'
    ? join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Adobe', 'CEP', 'extensions')
    : null;

async function statIfExists(path) {
  try { return await lstat(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Refuse to follow symlinks anywhere under an existing installation.
async function rejectSymlinks(path) {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to update a symlink: ${path}`);
  if (stat.isDirectory()) {
    for (const child of await readdir(path)) await rejectSymlinks(join(path, child));
  }
}

function enableCepDebug() {
  for (const version of [9, 10, 11, 12, 13]) {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/defaults', ['write', `com.adobe.CSXS.${version}`, 'PlayerDebugMode', '1'], { stdio: 'pipe' });
    } else {
      execFileSync('reg.exe', ['add', `HKCU\\Software\\Adobe\\CSXS.${version}`, '/v', 'PlayerDebugMode', '/t', 'REG_SZ', '/d', '1', '/f'], { stdio: 'pipe', windowsHide: true });
    }
  }
}

async function main() {
  if (!parent) throw new Error('Premiere CEP panel installation supports macOS and Windows only.');
  const destination = join(parent, 'com.vizpex.mcp');
  const existing = await statIfExists(destination);
  await mkdir(parent, { recursive: true });
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error('Panel destination is not a regular directory; no files were changed.');
    await rejectSymlinks(destination);
    const manifest = await readFile(join(destination, 'CSXS', 'manifest.xml'), 'utf8');
    if (!manifest.includes('ExtensionBundleId="com.vizpex.mcp"')) {
      throw new Error('Existing directory is not a recognized Vizpex panel; no files were changed.');
    }
    const backup = join(home, '.vizpex-mcp', 'panel-backups', `${Date.now()}-${randomBytes(4).toString('hex')}`);
    await mkdir(dirname(backup), { recursive: true });
    await cp(destination, backup, { recursive: true, force: false, errorOnExist: true });
    await cp(source, destination, { recursive: true, force: true });
    console.log(`Updated diagnostic panel: ${destination}`);
    console.log(`Previous installation backed up: ${backup}`);
  } else {
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
    console.log(`Installed diagnostic panel: ${destination}`);
  }
  const helper = join(root, 'scripts', 'panel-chat.mjs');
  const statusHelper = join(root, 'scripts', 'premiere-status.mjs');
  const sequenceHelper = join(root, 'scripts', 'premiere-sequence.mjs');
  let connectorDirectory = null;
  try {
    const locator = process.platform === 'win32' ? 'where.exe' : '/usr/bin/which';
    const found = execFileSync(locator, ['premiere-pro-mcp'], { encoding: 'utf8', timeout: 5000 }).trim().split(/\r?\n/)[0];
    if (found) connectorDirectory = dirname(found);
  } catch { /* The optional connector can be installed later. */ }
  if (!(await statIfExists(join(root, 'dist', 'ai', 'provider.js')))) {
    console.error('Chat backend is not built. Run npm run build and reinstall the panel.');
    process.exitCode = 1;
  } else {
    await writeFile(join(destination, 'panel-config.js'),
      `window.VIZPEX_PANEL_CONFIG = ${JSON.stringify({ node: process.execPath, helper, statusHelper, sequenceHelper, connectorDirectory })};\n`, { mode: 0o600 });
  }
  if (process.argv.includes('--skip-debug')) {
    console.log('CEP debug setting unchanged (--skip-debug).');
  } else {
    try {
      enableCepDebug();
      console.log('Enabled PlayerDebugMode for the current user in Adobe CEP 9–13.');
    } catch (error) {
      console.error(`Panel copied, but enabling Adobe CEP debug mode failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
  console.log('Restart Premiere Pro and open Window > Extensions > Vizpex MCP.');
  console.log('This diagnostic does not yet connect Vizpex MCP or provide editing/export.');
}

main().catch((error) => {
  console.error(`Premiere panel installation failed: ${error.message}`);
  process.exitCode = 1;
});
