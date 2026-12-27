#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import dotenv from 'dotenv';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CLI_BANNER, VERSION } from './version.js';
import { loadConfig, type VizpexConfig } from './config.js';
import { VizpexGateway } from './gateway/gateway.js';
import { isLoopbackHost, startHttpServer } from './gateway/http.js';
import { paths } from './paths.js';
import { PROMPT_CATALOG } from './prompts/prompts.js';
import { RESOURCE_CATALOG } from './prompts/resources.js';
import { createVizpexServer } from './server.js';

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set(['json', 'no-auth', 'help', 'version', 'readonly', 'admin', 'verbose', 'dry-run', 'with-schema']);

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
        continue;
      }
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags.set(key, true);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
      continue;
    }
    if (token === '-h') {
      flags.set('help', true);
      continue;
    }
    if (token === '-v') {
      flags.set('version', true);
      continue;
    }
    positionals.push(token);
  }
  return { positionals, flags };
}

function flagString(parsed: ParsedArgs, key: string): string | undefined {
  const value = parsed.flags.get(key);
  return typeof value === 'string' ? value : undefined;
}

function flagBool(parsed: ParsedArgs, key: string): boolean {
  return parsed.flags.get(key) === true;
}

function loadDotenvQuietly(): void {
  const candidates = [join(process.cwd(), '.env'), join(paths.root, '.env')];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate) || !existsSync(candidate)) continue;
    seen.add(candidate);
    try {
      dotenv.config({ path: candidate, override: false, quiet: true } as Parameters<typeof dotenv.config>[0]);
    } catch {
      // An unreadable .env must never prevent startup.
    }
  }
}

function resolveProfileFlag(parsed: ParsedArgs): string | undefined {
  const explicit = flagString(parsed, 'profile');
  if (explicit) return explicit;
  if (flagBool(parsed, 'readonly')) return 'readonly';
  if (flagBool(parsed, 'admin')) return 'admin';
  return undefined;
}

function buildConfig(parsed: ParsedArgs): VizpexConfig {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const host = flagString(parsed, 'host');
  const port = flagString(parsed, 'port');
  if (host !== undefined) env.VIZPEX_HTTP_HOST = host;
  if (port !== undefined) env.VIZPEX_HTTP_PORT = port;
  return loadConfig({ profile: resolveProfileFlag(parsed), env });
}

function printHelp(): void {
  const text = `${CLI_BANNER} ${VERSION}

Local-first video editing MCP server for the Vizpex editor.

USAGE
  vizpex-mcp [stdio] [--profile readonly|editor|admin]
  vizpex-mcp http [--host 127.0.0.1] [--port 8787] [--public-url <url>] [--no-auth] [--profile ...]
  vizpex-mcp doctor [--json]
  vizpex-mcp tools [--domain <domain>] [--search <query>] [--limit <n>] [--with-schema] [--json]
  vizpex-mcp prompts [--json]
  vizpex-mcp resources [--json]
  vizpex-mcp version [--json]
  vizpex-mcp help

COMMANDS
  stdio       Run the MCP server over stdio (default). Logs go to stderr only.
  http        Run the MCP Streamable HTTP server at /mcp with OAuth 2.1 + PKCE, dynamic client
              registration, a local consent page and refresh-token rotation. Auth is on by default.
  doctor      Check the editor adapter, FFmpeg/ffprobe, Python, registry and recovery ledger.
  tools       List or search the domain tool registry without starting a client.
  prompts     List the guided prompts exposed by the server.
  resources   List the MCP resources exposed by the server.

ENVIRONMENT (see .env.example)
  VIZPEX_PROFILE=editor            Capability profile: readonly | editor | admin.
  VIZPEX_ALLOW_ADMIN=1             Required together with VIZPEX_PROFILE=admin to unlock admin tools.
  VIZPEX_ADAPTER=local|bridge      Editor adapter. local = file-backed store; bridge = HTTP editor bridge.
  VIZPEX_PROJECT_STORE=<path>      Local project JSON store (default ~/.vizpex-mcp/project.json).
  VIZPEX_STATE_DIR=<path>          State directory for recovery, OAuth, refclone sessions (default ~/.vizpex-mcp).
  VIZPEX_ASSET_ROOT=<path>         Asset library root (default ~/VizpexAssets).
  VIZPEX_FFMPEG / VIZPEX_FFPROBE   FFmpeg binary paths (default: from PATH).
  VIZPEX_PYTHON=<path>             Python interpreter for helper scripts (default python3).
  VIZPEX_HTTP_HOST / VIZPEX_HTTP_PORT   HTTP bind (default 127.0.0.1:8787).
  VIZPEX_PUBLIC_URL=<url>          Public https origin for OAuth metadata when not bound to loopback.
  VIZPEX_OAUTH_PASSWORD=<secret>   Optional approval password shown on the consent page.
  VIZPEX_OAUTH_AUTO_APPROVE=1      Local-development only: skip the consent screen.
  VIZPEX_WHISPER_MODEL=base        faster-whisper model for captions.transcribe.

EXAMPLES
  vizpex-mcp                                   # stdio server for Claude Desktop / Claude Code / Cursor / OpenCode / Codex
  vizpex-mcp http --port 8787                  # Streamable HTTP + OAuth 2.1 + PKCE
  vizpex-mcp tools --search "xfade"            # find transition tools
  vizpex-mcp tools --domain captions --limit 10
  vizpex-mcp doctor

Nothing is uploaded anywhere by default: FFmpeg, faster-whisper, img/audio helpers and Remotion all run locally.
`;
  process.stdout.write(text);
}

async function runStdio(parsed: ParsedArgs): Promise<void> {
  const config = buildConfig(parsed);
  const gateway = new VizpexGateway({ config });
  const server = createVizpexServer(gateway);
  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`[vizpex-mcp] received ${signal}, closing stdio server\n`);
    try {
      await server.close();
    } catch {
      // ignore close errors during shutdown
    }
    await gateway.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('uncaughtException', (error) => {
    process.stderr.write(`[vizpex-mcp] uncaught exception: ${error.stack ?? error.message}\n`);
  });
  process.on('unhandledRejection', (reason) => {
    process.stderr.write(`[vizpex-mcp] unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}\n`);
  });
  await server.connect(transport);
  process.stderr.write(
    `[vizpex-mcp] stdio server ready (version ${config.version}, profile ${config.profile}, adapter ${config.adapter}, ${gateway.registry.counts().searchable} domain tools)\n`,
  );
}

async function runHttp(parsed: ParsedArgs): Promise<void> {
  const config = buildConfig(parsed);
  const gateway = new VizpexGateway({ config });
  const noAuth = flagBool(parsed, 'no-auth');
  const allowInsecureNoAuth = ['1', 'true', 'yes', 'on'].includes((process.env.VIZPEX_ALLOW_INSECURE_HTTP ?? '').trim().toLowerCase());
  const host = flagString(parsed, 'host') ?? config.httpHost;
  const portRaw = flagString(parsed, 'port');
  const port = portRaw !== undefined ? Number.parseInt(portRaw, 10) : config.httpPort;
  if (!Number.isFinite(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid --port value "${portRaw}". Expected 0-65535.`);
  }
  if (noAuth && !isLoopbackHost(host) && !allowInsecureNoAuth) {
    throw new Error(
      `Refusing --no-auth on non-loopback host "${host}". OAuth is enabled by default; for a trusted private network set VIZPEX_ALLOW_INSECURE_HTTP=1 explicitly.`,
    );
  }
  const started = await startHttpServer(gateway, config, {
    host,
    port,
    auth: !noAuth,
    allowInsecureNoAuth,
    publicUrl: flagString(parsed, 'public-url') ?? config.publicUrl,
  });
  const lines = [
    `${CLI_BANNER} ${VERSION} — Streamable HTTP server`,
    `  MCP endpoint : ${started.mcpUrl}`,
    `  Health       : ${started.publicUrl}/health`,
    `  Auth         : ${started.app.authEnabled ? 'OAuth 2.1 + PKCE (dynamic client registration, consent page, refresh rotation)' : 'DISABLED (--no-auth)'}`,
    ...(started.app.authEnabled
      ? [
          `  Resource meta: ${started.app.resourceMetadataUrl}`,
          `  Consent page : ${started.publicUrl}/consent${config.oauthAutoApprove ? ' (auto-approve enabled)' : ''}${config.oauthPassword ? ' (approval password required)' : ''}`,
        ]
      : []),
    `  Profile      : ${config.profile}${config.allowAdmin ? ' (admin unlocked)' : ''}`,
    `  Tools        : ${gateway.registry.counts().searchable} searchable domain tools`,
    'Press Ctrl+C to stop.',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    process.stderr.write(`[vizpex-mcp] received ${signal}, shutting down HTTP server\n`);
    await started.close();
    await gateway.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

async function runDoctor(parsed: ParsedArgs): Promise<number> {
  const config = buildConfig(parsed);
  const gateway = new VizpexGateway({ config });
  const [verification, recoveryStatus, adapterHealth] = await Promise.all([
    gateway.verifyConnection(),
    gateway.recovery.status(),
    gateway.adapter.health ? gateway.adapter.health().catch(() => null) : Promise.resolve(null),
  ]);
  const report = {
    ...gateway.describe(),
    checks: verification,
    recovery: recoveryStatus,
    adapter_health: adapterHealth,
  };
  if (flagBool(parsed, 'json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const counts = gateway.registry.counts();
    const lines = [
      `${CLI_BANNER} ${VERSION} — doctor`,
      `  Editor adapter : ${config.adapter}${verification.editor.connected ? ' (connected)' : ' (NOT connected)'} — project ${verification.editor.project_id ?? 'n/a'} @ revision ${verification.editor.revision ?? 'n/a'}`,
      `  FFmpeg         : ${verification.media.ffmpeg.ffmpeg.available ? 'ok' : 'MISSING'} (${config.ffmpegPath})`,
      `  ffprobe        : ${verification.media.ffmpeg.ffprobe.available ? 'ok' : 'MISSING'} (${config.ffprobePath})`,
      `  Python         : ${verification.python.available ? `ok (${verification.python.version ?? config.pythonPath})` : `unavailable (${config.pythonPath})`}`,
      `  Registry       : ${counts.total} tools (${counts.searchable} searchable) — readonly ${counts.by_profile.readonly}, editor ${counts.by_profile.editor}, admin ${counts.by_profile.admin}`,
      `  Profile        : ${config.profile}${config.allowAdmin ? ' (admin unlocked)' : ''}`,
      `  Recovery       : ${recoveryStatus.blocked ? `BLOCKED — ${recoveryStatus.pending_count} pending` : 'clear'}`,
      `  Project store  : ${config.adapter === 'local' ? config.projectStore : config.bridgeUrl}`,
      `  Asset root     : ${config.assetRoot}${existsSync(config.assetRoot) ? '' : ' (not created yet — run vizpex.assets.scaffold_folders)'}`,
      `  State dir      : ${config.stateDir}`,
      `  Default preset : ${config.defaultPreset}`,
    ];
    if (verification.warnings.length > 0) {
      lines.push('  Warnings:');
      for (const warning of verification.warnings) lines.push(`    - ${warning}`);
    }
    lines.push(verification.ready ? '  Result         : READY' : '  Result         : NOT READY (see warnings)');
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return verification.ready ? 0 : 1;
}

function runTools(parsed: ParsedArgs): number {
  const config = buildConfig(parsed);
  const gateway = new VizpexGateway({ config });
  const profile = gateway.effectiveProfile();
  const domain = flagString(parsed, 'domain');
  const query = flagString(parsed, 'search') ?? parsed.positionals[1];
  const limitRaw = flagString(parsed, 'limit');
  const limit = limitRaw !== undefined ? Math.max(1, Math.min(100, Number.parseInt(limitRaw, 10) || 20)) : 50;
  const result = gateway.searchTools({
    ...(query ? { query } : {}),
    ...(domain ? { domain } : {}),
    limit,
    ...(flagBool(parsed, 'with-schema') ? { include_schema: true } : {}),
  });
  if (flagBool(parsed, 'json')) {
    process.stdout.write(`${JSON.stringify({ ...result, profile }, null, 2)}\n`);
    return 0;
  }
  const lines: string[] = [];
  lines.push(`${CLI_BANNER} ${VERSION} — ${result.total} tool(s) for profile "${profile}"${domain ? ` in domain "${domain}"` : ''}${query ? ` matching "${query}"` : ''} (showing ${result.returned})`);
  for (const tool of result.tools) {
    const req = tool.required_args.filter((arg) => arg !== 'expected_revision');
    lines.push(`  ${tool.name}  [${tool.profile}${tool.side_effect === 'project' ? ', needs expected_revision' : tool.side_effect === 'filesystem' ? ', writes files' : ''}]`);
    lines.push(`      ${tool.summary}`);
    if (req.length > 0 || tool.optional_args.length > 0) {
      lines.push(`      args: ${req.length > 0 ? `required(${req.join(', ')})` : 'required(none)'}${tool.optional_args.length > 0 ? ` optional(${tool.optional_args.slice(0, 10).join(', ')}${tool.optional_args.length > 10 ? ', …' : ''})` : ''}`);
    }
  }
  if (result.tools.length === 0) lines.push(`  No tools matched. Domains: ${gateway.domainListing(profile).map((entry) => entry.domain).join(', ')}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function runPrompts(parsed: ParsedArgs): number {
  if (flagBool(parsed, 'json')) {
    process.stdout.write(`${JSON.stringify({ prompts: PROMPT_CATALOG }, null, 2)}\n`);
    return 0;
  }
  const lines = [`${CLI_BANNER} ${VERSION} — ${PROMPT_CATALOG.length} guided prompts`];
  for (const prompt of PROMPT_CATALOG) {
    lines.push(`  ${prompt.name}  args(${prompt.args.join(', ')})`);
    lines.push(`      ${prompt.description}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function runResources(parsed: ParsedArgs): number {
  if (flagBool(parsed, 'json')) {
    process.stdout.write(`${JSON.stringify({ resources: RESOURCE_CATALOG }, null, 2)}\n`);
    return 0;
  }
  const lines = [`${CLI_BANNER} ${VERSION} — ${RESOURCE_CATALOG.length} MCP resources`];
  for (const resource of RESOURCE_CATALOG) {
    lines.push(`  ${resource.uri}  (${resource.name})`);
    lines.push(`      ${resource.description}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function runVersion(parsed: ParsedArgs): void {
  if (flagBool(parsed, 'json')) {
    process.stdout.write(`${JSON.stringify({ name: '@vizpex/mcp-server', version: VERSION, node: process.version }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${CLI_BANNER} ${VERSION}\n`);
}

async function main(): Promise<void> {
  loadDotenvQuietly();
  const parsed = parseArgv(process.argv.slice(2));
  if (flagBool(parsed, 'help')) {
    printHelp();
    return;
  }
  const command = parsed.positionals[0] ?? 'stdio';
  if (flagBool(parsed, 'version') && command === 'stdio') {
    runVersion(parsed);
    return;
  }
  switch (command) {
    case 'stdio':
      await runStdio(parsed);
      return;
    case 'http':
    case 'serve':
      await runHttp(parsed);
      return;
    case 'doctor': {
      const code = await runDoctor(parsed);
      process.exitCode = code;
      return;
    }
    case 'tools': {
      const code = runTools(parsed);
      process.exitCode = code;
      return;
    }
    case 'prompts':
      process.exitCode = runPrompts(parsed);
      return;
    case 'resources':
      process.exitCode = runResources(parsed);
      return;
    case 'version':
      runVersion(parsed);
      return;
    case 'help':
      printHelp();
      return;
    default:
      process.stderr.write(`Unknown command "${command}". Run "vizpex-mcp help" for usage.\n`);
      process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`vizpex-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
