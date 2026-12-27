#!/usr/bin/env node
// Read-only handshake against an explicitly installed Premiere connector.
// This is not an editor adapter and cannot execute arbitrary tools or scripts.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const timeoutMs = 20_000;
const client = new Client({ name: 'vizpex-premiere-check', version: '1.0.0' });
const env = {};
for (const name of ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'WINDIR']) {
  if (process.env[name]) env[name] = process.env[name];
}
Object.assign(env, {
  PREMIERE_MCP_CAPABILITIES: 'inspect',
  PREMIERE_MCP_TOOL_PACKS: 'inspection',
  PREMIERE_BRIDGE_MODE: 'cep',
  PREMIERE_MCP_PROTOCOL_MODE: 'legacy',
  PREMIERE_MCP_TELEMETRY: '0',
  PREMIERE_MCP_UPDATE_CHECK: '0',
});
const transport = new StdioClientTransport({
  command: process.platform === 'win32' ? 'premiere-pro-mcp.cmd' : 'premiere-pro-mcp',
  args: [],
  env,
  stderr: 'ignore',
});

let timer;
try {
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Connector timed out.')), timeoutMs);
  });
  const outcome = await Promise.race([
    (async () => {
      await client.connect(transport);
      return client.callTool({ name: 'verify_premiere_connection', arguments: {} });
    })(),
    timeout,
  ]);
  if (outcome.isError) throw new Error('Premiere connector did not verify the host.');
  let data = outcome.structuredContent;
  if (!data && Array.isArray(outcome.content)) {
    const item = outcome.content.find((entry) => entry.type === 'text');
    if (item) { try { data = JSON.parse(item.text); } catch { /* malformed response */ } }
  }
  // Accept only the documented, privacy-safe first-run result.
  const nested = data?.data ?? data;
  if (!nested || nested.schemaVersion !== 'premiere-pro-mcp.first-run.v1' || nested.overall !== 'ready') {
    throw new Error('Premiere connector did not return a verified ready result.');
  }
  process.stdout.write(JSON.stringify({ ok: true, connector: 'installed-premiere-mcp', scope: 'read-only-first-run', editing_bridge: false }));
} catch {
  process.stdout.write(JSON.stringify({ ok: false, code: 'PREMIERE_CHECK_FAILED', message: 'Installed Premiere connector could not verify an open project and sequence.' }));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
  await transport.close().catch(() => {});
}
