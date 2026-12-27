#!/usr/bin/env node
/**
 * Build the desktop MCPB bundle for Vizpex MCP Server.
 *
 *   node scripts/build-mcpb.mjs [--skip-install] [--keep-staging]
 *
 * Steps:
 *   1. Ensure dist/ is built (runs `npm run build` when dist/cli.js is missing).
 *   2. Stage a self-contained bundle under .mcpb-staging/:
 *        manifest.json          (from mcpb/manifest.json, version synced with package.json)
 *        server/                dist, production node_modules, package.json,
 *                               Python helpers, assets-schema, remotion-studio, skills, docs
 *   3. Validate the manifest with the official `mcpb` CLI.
 *   4. Pack release-artifacts/vizpex-mcp-server-<version>.mcpb and report its hash.
 *
 * The bundle is a zip archive; nothing is published or uploaded.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STAGING = join(ROOT, '.mcpb-staging');
const SERVER_DIR = join(STAGING, 'server');
const ARTIFACTS = join(ROOT, 'release-artifacts');
const MCPB_CLI = join(ROOT, 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');

const args = new Set(process.argv.slice(2));
const skipInstall = args.has('--skip-install');
const keepStaging = args.has('--keep-staging');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const bundleName = `vizpex-mcp-server-${version}.mcpb`;
const bundlePath = join(ARTIFACTS, bundleName);

function log(message) {
  process.stdout.write(`[build-mcpb] ${message}\n`);
}

function fail(message) {
  process.stderr.write(`[build-mcpb] ERROR: ${message}\n`);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? ROOT,
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.error) fail(`Failed to run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const details = options.capture ? `\n${result.stdout ?? ''}\n${result.stderr ?? ''}` : '';
    fail(`${command} ${commandArgs.join(' ')} exited with code ${result.status}${details}`);
  }
  return result;
}

function npmCommand() {
  // Prefer the npm CLI script of the Node process running this build (works on every OS, no shell).
  const execPath = process.env.npm_execpath;
  if (execPath && existsSync(execPath) && /npm-cli\.js$|npm-cli\.cjs$/.test(execPath)) {
    return { command: process.execPath, prefix: [execPath] };
  }
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(bundled)) return { command: process.execPath, prefix: [bundled] };
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] };
}

function runNpm(npmArgs, options = {}) {
  const npm = npmCommand();
  return run(npm.command, [...npm.prefix, ...npmArgs], options);
}

function shouldCopy(source) {
  const base = source.split(sep).pop() ?? '';
  return base !== '.DS_Store' && base !== 'Thumbs.db';
}

function copyTree(relativeSource, relativeDestination = relativeSource, extraFilter = () => true) {
  const source = join(ROOT, relativeSource);
  if (!existsSync(source)) return false;
  const destination = join(SERVER_DIR, relativeDestination);
  cpSync(source, destination, {
    recursive: true,
    dereference: true,
    filter: (src) => shouldCopy(src) && extraFilter(src),
  });
  return true;
}

function copyFileToServer(relativeSource) {
  const source = join(ROOT, relativeSource);
  if (!existsSync(source)) return false;
  mkdirSync(dirname(join(SERVER_DIR, relativeSource)), { recursive: true });
  cpSync(source, join(SERVER_DIR, relativeSource));
  return true;
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function directorySize(dir) {
  return walk(dir).reduce((total, file) => total + statSync(file).size, 0);
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function main() {
  if (!existsSync(MCPB_CLI)) fail(`mcpb CLI not found at ${MCPB_CLI}. Run "npm install" first.`);

  if (!existsSync(join(ROOT, 'dist', 'cli.js'))) {
    log('dist/cli.js missing — running npm run build');
    runNpm(['run', 'build']);
  }
  if (!existsSync(join(ROOT, 'dist', 'cli.js'))) fail('dist/cli.js is still missing after build.');

  log(`Staging MCPB bundle v${version} in ${STAGING}`);
  rmSync(STAGING, { recursive: true, force: true });
  mkdirSync(SERVER_DIR, { recursive: true });
  mkdirSync(ARTIFACTS, { recursive: true });

  // 1. manifest.json with the package version injected.
  const manifest = JSON.parse(readFileSync(join(ROOT, 'mcpb', 'manifest.json'), 'utf8'));
  manifest.version = version;
  writeFileSync(join(STAGING, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  // 2. Server payload.
  copyTree('dist');
  copyTree('premiere-panel');
  copyFileToServer('package.json');
  copyFileToServer('package-lock.json');
  copyFileToServer('README.md');
  copyFileToServer('CHANGELOG.md');
  copyFileToServer('SECURITY.md');
  copyFileToServer('LICENSE');
  copyFileToServer('THIRD_PARTY_NOTICES.md');
  copyFileToServer('.env.example');
  copyTree('assets-schema');
  copyTree('scripts', 'scripts', (src) => !src.endsWith(`${sep}__pycache__`) && !src.endsWith('.pyc'));
  copyTree('skills', 'skills', (src) => !src.includes(`${sep}.DS_Store`));
  copyTree('docs', 'docs');

  // Remotion studio source only (no node_modules, renders or caches).
  const studioExcluded = new Set(['node_modules', 'out', 'build', '.cache', 'renders', '.DS_Store']);
  copyTree('remotion-studio', 'remotion-studio', (src) => {
    const rel = src.slice(join(ROOT, 'remotion-studio').length).split(sep).filter(Boolean);
    return !rel.some((part) => studioExcluded.has(part));
  });

  // 3. Production dependencies only, installed from the lockfile.
  if (skipInstall && existsSync(join(SERVER_DIR, 'node_modules'))) {
    log('Skipping dependency install (--skip-install)');
  } else {
    log('Installing production dependencies with npm ci --omit=dev');
    runNpm(
      ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: SERVER_DIR, env: { npm_config_update_notifier: 'false' } },
    );
  }
  if (!existsSync(join(SERVER_DIR, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'))) {
    fail('Production dependency install did not produce node_modules/@modelcontextprotocol/sdk.');
  }
  // Remove any stray platform-specific junk from node_modules.
  for (const junk of ['.package-lock.json', '.DS_Store']) {
    const candidate = join(SERVER_DIR, 'node_modules', junk);
    if (existsSync(candidate) && junk === '.DS_Store') rmSync(candidate, { force: true });
  }

  // 4. Validate manifest.
  log('Validating manifest.json with mcpb');
  const validation = run(process.execPath, [MCPB_CLI, 'validate', join(STAGING, 'manifest.json')], { capture: true });
  if (validation.stdout.trim()) log(validation.stdout.trim());

  // 5. Pack.
  rmSync(bundlePath, { force: true });
  log(`Packing ${bundleName}`);
  const packing = run(process.execPath, [MCPB_CLI, 'pack', STAGING, bundlePath], { capture: true });
  if (packing.stdout.trim()) log(packing.stdout.trim());
  if (!existsSync(bundlePath)) fail(`mcpb pack did not create ${bundlePath}`);

  const bundleBytes = statSync(bundlePath).size;
  const stagingBytes = directorySize(SERVER_DIR);
  const summary = {
    ok: true,
    bundle: bundlePath,
    name: manifest.name,
    display_name: manifest.display_name,
    version,
    bundle_bytes: bundleBytes,
    bundle_mb: Math.round((bundleBytes / (1024 * 1024)) * 100) / 100,
    staging_bytes: stagingBytes,
    sha256: sha256File(bundlePath),
    entry_point: manifest.server.entry_point,
    mcp_config: manifest.server.mcp_config,
    server_files: walk(SERVER_DIR).length,
    manifest_validated: true,
  };
  writeFileSync(join(ARTIFACTS, 'mcpb-build-report.json'), `${JSON.stringify(summary, null, 2)}\n`);
  if (!keepStaging) rmSync(STAGING, { recursive: true, force: true });

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.stack ?? error.message : String(error));
}
