#!/usr/bin/env node
/**
 * Build distributable Claude plugin + Agent Skill artifacts.
 *
 *   node scripts/build-plugin-artifacts.mjs
 *
 * Produces in release-artifacts/:
 *   vizpex-editor-plugin-<version>.zip   Claude Code plugin bundle
 *                                        (.claude-plugin/plugin.json, marketplace.json, .mcp.json, skills/, docs)
 *   vizpex-editor-skill-<version>.zip    Standalone Agent Skill (vizpex-editor/SKILL.md + reference files)
 *   plugin-build-report.json             Entry listing, sizes and SHA-256 hashes
 *
 * If the desktop bundle (vizpex-mcp-server-<version>.mcpb) already exists in
 * release-artifacts/ it is listed in the report as well. Nothing is published.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = join(ROOT, 'release-artifacts');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const now = new Date().toISOString();

function fail(message) {
  process.stderr.write(`[build-plugin] ERROR: ${message}\n`);
  process.exit(1);
}

function log(message) {
  process.stdout.write(`[build-plugin] ${message}\n`);
}

function listFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function addFile(zip, sourcePath, zipPath) {
  zip.addFile(zipPath, readFileSync(sourcePath));
}

function addDir(zip, sourceDir, zipPrefix) {
  for (const file of listFiles(sourceDir)) {
    const rel = relative(sourceDir, file).split(sep).join('/');
    addFile(zip, file, `${zipPrefix}/${rel}`);
  }
}

function writeZip(zip, target, label) {
  zip.writeZip(target);
  if (!existsSync(target)) fail(`${label}: archive was not created at ${target}`);
  const check = new AdmZip(target);
  const entries = check.getEntries().map((entry) => entry.entryName);
  if (entries.length === 0) fail(`${label}: archive is empty`);
  return entries;
}

function main() {
  mkdirSync(ARTIFACTS, { recursive: true });

  const required = [
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.mcp.json',
    'skills/vizpex-editor/SKILL.md',
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
  ];
  for (const rel of required) {
    if (!existsSync(join(ROOT, rel))) fail(`Missing required file for plugin packaging: ${rel}`);
  }

  const pluginManifest = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  const marketplace = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const mcpConfig = JSON.parse(readFileSync(join(ROOT, '.mcp.json'), 'utf8'));
  const skillText = readFileSync(join(ROOT, 'skills/vizpex-editor/SKILL.md'), 'utf8');

  // Basic integrity checks so a broken plugin can never be packaged silently.
  if (!/^---\n[\s\S]*?\bname:\s*vizpex-editor\b[\s\S]*?\bdescription:\s*.+[\s\S]*?\n---/.test(skillText)) {
    fail('skills/vizpex-editor/SKILL.md must start with YAML frontmatter containing name: vizpex-editor and a description.');
  }
  const server = mcpConfig?.mcpServers?.vizpex;
  if (!server || typeof server.command !== 'string' || !Array.isArray(server.args)) {
    fail('.mcp.json must define mcpServers.vizpex with command and args.');
  }
  if (pluginManifest.name !== 'vizpex') fail('.claude-plugin/plugin.json name must be "vizpex".');
  if (!Array.isArray(marketplace.plugins) || !marketplace.plugins.some((plugin) => plugin.name === 'vizpex')) {
    fail('.claude-plugin/marketplace.json must list the vizpex plugin.');
  }

  // Sync versions inside the packaged copies.
  pluginManifest.version = version;
  marketplace.metadata = { ...(marketplace.metadata ?? {}), version };
  marketplace.plugins = marketplace.plugins.map((plugin) => (plugin.name === 'vizpex' ? { ...plugin, version } : plugin));

  // ---- 1. Claude Code plugin bundle --------------------------------------
  const pluginZipName = `vizpex-editor-plugin-${version}.zip`;
  const pluginZipPath = join(ARTIFACTS, pluginZipName);
  const pluginZip = new AdmZip();
  pluginZip.addFile('.claude-plugin/plugin.json', Buffer.from(`${JSON.stringify(pluginManifest, null, 2)}\n`));
  pluginZip.addFile('.claude-plugin/marketplace.json', Buffer.from(`${JSON.stringify(marketplace, null, 2)}\n`));
  addFile(pluginZip, join(ROOT, '.mcp.json'), '.mcp.json');
  addDir(pluginZip, join(ROOT, 'skills'), 'skills');
  for (const rel of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md', 'CHANGELOG.md']) {
    if (existsSync(join(ROOT, rel))) addFile(pluginZip, join(ROOT, rel), rel);
  }
  for (const rel of ['docs/ARCHITECTURE.md', 'docs/WORKFLOWS.md', 'docs/EDITOR_BRIDGE.md', 'docs/ASSETS.md']) {
    if (existsSync(join(ROOT, rel))) addFile(pluginZip, join(ROOT, rel), rel);
  }
  const pluginEntries = writeZip(pluginZip, pluginZipPath, 'plugin bundle');
  log(`Plugin bundle: ${pluginZipPath} (${pluginEntries.length} entries)`);

  // ---- 2. Standalone Agent Skill ------------------------------------------
  const skillZipName = `vizpex-editor-skill-${version}.zip`;
  const skillZipPath = join(ARTIFACTS, skillZipName);
  const skillZip = new AdmZip();
  addDir(skillZip, join(ROOT, 'skills/vizpex-editor'), 'vizpex-editor');
  const skillEntries = writeZip(skillZip, skillZipPath, 'agent skill');
  log(`Agent Skill: ${skillZipPath} (${skillEntries.length} entries)`);

  // ---- 3. Report -----------------------------------------------------------
  const desktopBundleName = `vizpex-mcp-server-${version}.mcpb`;
  const desktopBundlePath = join(ARTIFACTS, desktopBundleName);
  const desktopBundle = existsSync(desktopBundlePath)
    ? {
        path: desktopBundlePath,
        bytes: statSync(desktopBundlePath).size,
        sha256: sha256File(desktopBundlePath),
      }
    : null;

  const report = {
    ok: true,
    generated_at: now,
    version,
    plugin: {
      name: pluginManifest.name,
      version,
      path: pluginZipPath,
      bytes: statSync(pluginZipPath).size,
      sha256: sha256File(pluginZipPath),
      entries: pluginEntries,
      mcp: server,
      skill: 'skills/vizpex-editor/SKILL.md',
    },
    agent_skill: {
      name: 'vizpex-editor',
      path: skillZipPath,
      bytes: statSync(skillZipPath).size,
      sha256: sha256File(skillZipPath),
      entries: skillEntries,
    },
    desktop_bundle: desktopBundle,
    install_hints: {
      claude_code_plugin_local: 'claude --plugin-dir <unzipped plugin dir>',
      claude_code_marketplace: '/plugin marketplace add <repo-or-unzipped-plugin-dir> then /plugin install vizpex@vizpex',
      agent_skill: 'Copy the vizpex-editor folder into ~/.claude/skills/ (or the client skills directory).',
      desktop_mcpb: desktopBundle ? 'Double-click the .mcpb file in Claude Desktop, or Settings → Extensions → Advanced settings → Install Extension.' : 'Run npm run build:mcpb first to produce the .mcpb bundle.',
    },
  };
  writeFileSync(join(ARTIFACTS, 'plugin-build-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.stack ?? error.message : String(error));
}
