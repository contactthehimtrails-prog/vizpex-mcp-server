#!/usr/bin/env node
// Bounded, read-only inspection through the installed Premiere MCP server.
// This is not an EditorAdapter and does not permit arbitrary MCP tool calls.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { isVerifiedReadOnlyConnection } from './premiere-status-validation.mjs';

const client = new Client({ name: 'vizpex-premiere-inspect', version: '1.0.0' });
const env = {};
for (const name of ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'WINDIR']) {
  if (process.env[name]) env[name] = process.env[name];
}
Object.assign(env, {
  PREMIERE_MCP_CAPABILITIES: 'inspect',
  PREMIERE_MCP_TOOL_PACKS: 'inspection',
  PREMIERE_MCP_PROTOCOL_MODE: 'legacy',
  PREMIERE_MCP_TELEMETRY: '0',
  PREMIERE_MCP_UPDATE_CHECK: '0',
});
const transport = new StdioClientTransport({
  command: process.platform === 'win32' ? 'premiere-pro-mcp.cmd' : 'premiere-pro-mcp',
  args: [], env, stderr: 'ignore',
});
function resultData(result) {
  if (result.isError) throw new Error('Connector tool failed');
  let data = result.structuredContent;
  if (!data && Array.isArray(result.content)) {
    const item = result.content.find((entry) => entry.type === 'text');
    if (item) data = JSON.parse(item.text);
  }
  if (!data || data.ok === false) throw new Error('Connector returned a failure');
  return data;
}
let timer;
try {
  const args = process.argv.slice(2);
  if (args.length > 4 || args.length % 2 !== 0) throw new Error('Invalid arguments');
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--offset', '--sequence-id'].includes(args[i]) || Object.hasOwn(options, args[i])) throw new Error('Invalid arguments');
    options[args[i]] = args[i + 1];
  }
  const offsetText = options['--offset'] ?? '0';
  if (!/^(0|[1-9]\d{0,8})$/.test(offsetText)) throw new Error('Invalid offset');
  const offset = Number(offsetText);
  const expectedId = options['--sequence-id'];
  if ((offset > 0 && !expectedId) || (expectedId !== undefined && (typeof expectedId !== 'string' || !expectedId.trim() || expectedId.length > 512))) {
    throw new Error('Sequence identity required');
  }
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Connector timed out')), 20000);
  });
  const sequence = await Promise.race([
    (async () => {
      await client.connect(transport);
      const check = resultData(await client.callTool({ name: 'verify_premiere_connection', arguments: {} }));
      if (!isVerifiedReadOnlyConnection(check)) throw new Error('Read-only connection not verified');
      const result = resultData(await client.callTool({ name: 'get_active_sequence', arguments: { clip_limit: 50, clip_offset: offset } }));
      const data = result.data ?? result;
      if (!data || typeof data !== 'object' || !data.pagination || typeof data.pagination.truncated !== 'boolean') {
        throw new Error('Invalid or unbounded sequence response');
      }
      if (typeof data.id !== 'string' || !data.id || (expectedId !== undefined && data.id !== expectedId) ||
          data.pagination.offset !== offset ||
          (data.pagination.truncated && (!Number.isInteger(data.pagination.nextOffset) || data.pagination.nextOffset <= offset))) {
        throw new Error('Sequence identity or pagination mismatch');
      }
      return data;
    })(),
    timeout,
  ]);
  process.stdout.write(JSON.stringify({
    ok: true, scope: 'premiere-read-only-sequence-page', editing_bridge: false,
    warning: 'One bounded page only; do not treat this as a complete edit snapshot when truncated.',
    sequence,
  }));
} catch {
  process.stdout.write(JSON.stringify({ ok: false, code: 'PREMIERE_INSPECTION_FAILED', message: 'The installed connector could not return a bounded sequence page.' }));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
  await transport.close().catch(() => {});
}
