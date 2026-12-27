import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.js';

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(paths.root, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const VERSION: string = readVersion();
export const CLI_BANNER = 'vizpex-mcp';
export const PACKAGE_NAME = '@vizpex/mcp-server';
