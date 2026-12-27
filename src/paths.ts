import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = dirname(fileURLToPath(import.meta.url));

/** Package root for both `src/` (tsx/vitest) and `dist/` (compiled npm package / MCPB). */
export const PACKAGE_ROOT = resolve(process.env.VIZPEX_PACKAGE_ROOT || join(moduleDir, '..'));

export const paths = {
  root: PACKAGE_ROOT,
  scripts: join(PACKAGE_ROOT, 'scripts'),
  assetsSchema: join(PACKAGE_ROOT, 'assets-schema'),
  remotionStudio: join(PACKAGE_ROOT, 'remotion-studio'),
  skills: join(PACKAGE_ROOT, 'skills'),
  docs: join(PACKAGE_ROOT, 'docs'),
} as const;

export function scriptPath(name: string): string {
  return join(paths.scripts, name);
}
