import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { isAbsolute } from 'node:path';
import { VizpexError } from '../util/result.js';

/** A preview session is deliberately read-only; it cannot apply edits. */
export interface PremierePreviewPlan {
  sequence_id?: string;
  operations: Array<{
    type: 'insert_clip' | 'remove_clip';
    item_id?: string;
    node_id?: string;
    start_seconds?: number;
    video_track_index?: number;
    audio_track_index?: number;
    ripple?: boolean;
    include_linked?: boolean;
  }>;
}

interface ConnectorClient {
  connect(transport: StdioClientTransport): Promise<void>;
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close(): Promise<void>;
}

function unwrap(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== 'object') throw new Error('Invalid connector result');
  const envelope = result as Record<string, unknown>;
  if (envelope.isError === true) throw new Error('Connector rejected the request');
  let data = envelope.structuredContent;
  if (!data && Array.isArray(envelope.content)) {
    const text = envelope.content.find((item: { type?: string }) => item.type === 'text') as { text?: string } | undefined;
    if (text?.text) data = JSON.parse(text.text);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data as Record<string, unknown>).ok === false) {
    throw new Error('Invalid connector response');
  }
  return data as Record<string, unknown>;
}

/**
 * Keeps a single connector process alive across inspection and previews.
 * Apply is intentionally absent until durable mutation recovery is wired.
 */
export class PremierePreviewSession {
  private readonly client: ConnectorClient;
  private readonly transport: StdioClientTransport;
  private tail: Promise<unknown> = Promise.resolve();
  private ready = false;
  private closed = false;
  private readonly timeoutMs: number;

  get isClosed(): boolean { return this.closed; }

  constructor(options: { client?: ConnectorClient; transport?: StdioClientTransport; timeoutMs?: number } = {}) {
    this.client = options.client ?? new Client({ name: 'vizpex-premiere-preview', version: '1.0.0' });
    this.timeoutMs = options.timeoutMs ?? 20000;
    const env: Record<string, string> = {};
    for (const key of ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'WINDIR']) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    Object.assign(env, {
      PREMIERE_MCP_CAPABILITIES: 'inspect',
      PREMIERE_MCP_TOOL_PACKS: 'essential',
      PREMIERE_MCP_PROTOCOL_MODE: 'legacy',
      PREMIERE_MCP_TELEMETRY: '0',
      PREMIERE_MCP_UPDATE_CHECK: '0',
    });
    this.transport = options.transport ?? new StdioClientTransport({
      command: process.platform === 'win32' ? 'premiere-pro-mcp.cmd' : 'premiere-pro-mcp',
      args: [], env, stderr: 'ignore',
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async ensureReady(): Promise<void> {
    if (this.closed) throw new Error('Session is closed');
    if (this.ready) return;
    await this.client.connect(this.transport);
    if (this.closed) throw new Error('Session is closed');
    const check = unwrap(await this.client.callTool({ name: 'verify_premiere_connection', arguments: {} }));
    const data = (check.data ?? check) as Record<string, unknown>;
    const safe = data?.safeCheck as Record<string, unknown> | undefined;
    if (data?.schemaVersion !== 'premiere-pro-mcp.first-run.v1' || data.overall !== 'ready' ||
        safe?.readOnly !== true || safe.mutatesProject !== false) throw new Error('Connection was not verified read-only');
    if (this.closed) throw new Error('Session is closed');
    this.ready = true;
  }

  async preview(plan: PremierePreviewPlan, expectedProjectPath: string): Promise<Record<string, unknown>> {
    if (!plan || !Array.isArray(plan.operations) || plan.operations.length < 1 || plan.operations.length > 100 ||
        plan.operations.some((op) => !op || !['insert_clip', 'remove_clip'].includes(op.type)) ||
        !expectedProjectPath || !isAbsolute(expectedProjectPath) || expectedProjectPath.length > 4096) {
      throw new VizpexError('PREMIERE_PREVIEW_INVALID', 'A bounded plan and saved project path are required.');
    }
    return this.enqueue(async () => {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            (async () => {
              await this.ensureReady();
              if (this.closed) throw new Error('Session is closed');
              const result = unwrap(await this.client.callTool({
                name: 'preview_edit_plan',
                arguments: { plan, expected_project_path: expectedProjectPath },
              }));
              const data = result.data as Record<string, unknown> | undefined;
              if (!data || data.applied !== false || typeof data.confirmationToken !== 'string' ||
                  data.confirmationToken.length === 0) throw new Error('Invalid preview receipt');
              return result;
            })(),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Preview timeout')), this.timeoutMs); }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch {
        this.ready = false;
        this.closed = true;
        await this.client.close().catch(() => {});
        throw new VizpexError('PREMIERE_PREVIEW_FAILED', 'Read-only Premiere preview failed; no edit was requested.');
      }
    });
  }

  async close(): Promise<void> {
    await this.enqueue(async () => {
      this.closed = true;
      this.ready = false;
      await this.client.close();
    });
  }
}
