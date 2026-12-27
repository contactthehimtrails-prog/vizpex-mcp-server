#!/usr/bin/env node
import { cp, mkdir, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'premiere-panel');
const parent = process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions')
  : process.platform === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Adobe', 'CEP', 'extensions')
    : null;

if (!parent) {
  console.error('Premiere CEP panel installation supports macOS and Windows only.');
  process.exitCode = 1;
} else {
  const destination = join(parent, 'com.vizpex.mcp');
  let exists = false;
  try { await access(destination); exists = true; } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (exists) {
    console.error(`Panel destination already exists: ${destination}. No files were overwritten.`);
    process.exitCode = 1;
  } else {
    await mkdir(parent, { recursive: true });
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
    console.log(`Installed diagnostic panel: ${destination}`);
    console.log('Restart Premiere Pro and open Window > Extensions > Vizpex MCP.');
    console.log('The panel is unsigned; the relevant Adobe CEP debug setting may be required.');
    console.log('This diagnostic does not yet connect Vizpex MCP or provide editing/export.');
  }
}
