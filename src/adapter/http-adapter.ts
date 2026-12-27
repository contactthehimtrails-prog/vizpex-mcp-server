import WebSocket from 'ws';
import type {
  AdapterHealth,
  ApplyPatchOptions,
  ApplyPatchResult,
  CheckpointInfo,
  DryRunResult,
  EditorAdapter,
  EditorPatch,
  ProjectGraph,
  RollbackResult,
} from './types.js';
import { BridgeUnavailableError, PatchInvalidError, RevisionConflictError } from './errors.js';
import { UncertainOutcomeError, VizpexError } from '../util/result.js';
import { deepClone } from '../util/fs.js';

export interface HttpEditorAdapterOptions {
  baseUrl: string;
  token?: string;
  /** Per-request timeout for mutations, in milliseconds. */
  mutationTimeoutMs?: number;
  /** Per-request timeout for reads, in milliseconds. */
  readTimeoutMs?: number;
  /** Subscribe to revision events over WebSocket. Defaults to true. */
  watch?: boolean;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
}

interface BridgeErrorBody {
  ok?: boolean;
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
  applied?: boolean;
}

/** Error raised for a bridge response that definitively did not apply the mutation. */
class BridgeRejectedError extends VizpexError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, { details });
    this.name = 'BridgeRejectedError';
  }
}

interface BridgeEnvelope<T> {
  status: number;
  data: T;
}

/**
 * HTTP + WebSocket EditorAdapter for a local Vizpex editor bridge (default
 * http://127.0.0.1:51847). REST carries commands; WebSocket `/ws` carries
 * revision-change events. The bridge protocol is documented in
 * docs/EDITOR_BRIDGE.md.
 */
export class HttpEditorAdapter implements EditorAdapter {
  readonly kind = 'http-bridge';
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly mutationTimeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketImpl: typeof WebSocket;
  private ws: WebSocket | null = null;
  private wsReconnectTimer: NodeJS.Timeout | null = null;
  private wsAttempts = 0;
  private closed = false;
  private lastRevisionSeen: number | null = null;
  private readonly listeners = new Set<(revision: number) => void>();

  constructor(options: HttpEditorAdapterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.mutationTimeoutMs = options.mutationTimeoutMs ?? 60_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    if (options.watch ?? true) this.connectWebSocket();
  }

  onRevision(listener: (revision: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get lastWebSocketRevision(): number | null {
    return this.lastRevisionSeen;
  }

  close(): void {
    this.closed = true;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        // ws emits an asynchronous error when a CONNECTING socket is closed.
        // Keep an error handler after removing application listeners so shutdown
        // cannot become an unhandled process-level exception.
        this.ws.on('error', () => undefined);
        this.ws.close();
      } catch {
        // Socket was already closing.
      }
      this.ws = null;
    }
  }

  private connectWebSocket(): void {
    if (this.closed) return;
    const wsUrl = this.baseUrl.replace(/^http/i, 'ws') + '/ws';
    try {
      const socket = new this.WebSocketImpl(wsUrl, {
        headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
      });
      this.ws = socket;
      socket.on('open', () => {
        this.wsAttempts = 0;
      });
      socket.on('message', (raw) => {
        try {
          const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
          const message = JSON.parse(text) as { type?: string; revision?: number };
          if (typeof message.revision === 'number') {
            this.lastRevisionSeen = message.revision;
            for (const listener of this.listeners) {
              try {
                listener(message.revision);
              } catch {
                // Listener failures must not break the socket loop.
              }
            }
          }
        } catch {
          // Ignore malformed bridge notifications.
        }
      });
      socket.on('error', () => {
        // The close handler schedules reconnection.
      });
      socket.on('close', () => {
        if (this.ws === socket) this.ws = null;
        if (!this.closed) this.scheduleReconnect();
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.wsReconnectTimer) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(5, this.wsAttempts));
    this.wsAttempts += 1;
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      this.connectWebSocket();
    }, delay);
    this.wsReconnectTimer.unref?.();
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<BridgeEnvelope<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: unknown = undefined;
      if (text.trim() !== '') {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { message: text.slice(0, 500) };
        }
      }
      if (!response.ok) {
        const err = (parsed ?? {}) as BridgeErrorBody;
        const code = typeof err.code === 'string' ? err.code : response.status === 409 ? 'REVISION_CONFLICT' : 'BRIDGE_REJECTED';
        const message = typeof err.message === 'string' ? err.message : `Editor bridge returned HTTP ${response.status}.`;
        const details = err.details;
        if (code === 'REVISION_CONFLICT') {
          const actual = typeof details?.actual_revision === 'number' ? details.actual_revision : -1;
          throw new RevisionConflictError(typeof details?.expected_revision === 'number' ? details.expected_revision : -1, actual);
        }
        if (response.status >= 500) {
          throw new UncertainOutcomeError(message, { status: response.status, code });
        }
        if (err.applied === false || response.status < 500) {
          if (code === 'PATCH_INVALID' || code === 'NOT_FOUND' || code === 'IDEMPOTENCY_KEY_REUSED' || code === 'NO_CHECKPOINT') {
            throw new BridgeRejectedError(code, message, details);
          }
          if (response.status === 404 || response.status === 405) {
            throw new VizpexError('UNSUPPORTED_BY_BRIDGE', message, { details: { path, status: response.status } });
          }
          throw new BridgeRejectedError(code, message, details);
        }
      }
      return { status: response.status, data: parsed as T };
    } finally {
      clearTimeout(timer);
    }
  }

  private async mutation<T>(method: 'POST', path: string, body: unknown): Promise<T> {
    try {
      const { data } = await this.request<T>(method, path, body, this.mutationTimeoutMs);
      return data;
    } catch (error) {
      if (error instanceof RevisionConflictError || error instanceof BridgeRejectedError || error instanceof VizpexError) {
        if (error instanceof VizpexError && !(error instanceof UncertainOutcomeError) && !(error instanceof RevisionConflictError) && !(error instanceof BridgeRejectedError)) {
          throw error;
        }
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new UncertainOutcomeError(`Editor bridge request did not return a trustworthy outcome (${message}). Inspect recovery before retrying.`, {
        path,
        reason: message,
      });
    }
  }

  async getProjectGraph(): Promise<ProjectGraph> {
    try {
      const { data } = await this.request<ProjectGraph>('GET', '/graph', undefined, this.readTimeoutMs);
      return deepClone(data);
    } catch (error) {
      if (error instanceof VizpexError) throw error;
      throw new BridgeUnavailableError(this.baseUrl, error);
    }
  }

  async getRevision(): Promise<number> {
    try {
      const { data } = await this.request<{ revision: number; project_id?: string }>('GET', '/revision', undefined, this.readTimeoutMs);
      if (typeof data?.revision !== 'number') throw new Error('Bridge /revision response is missing a numeric revision.');
      return data.revision;
    } catch (error) {
      if (error instanceof VizpexError) throw error;
      throw new BridgeUnavailableError(this.baseUrl, error);
    }
  }

  async health(): Promise<AdapterHealth> {
    try {
      const { data } = await this.request<AdapterHealth>('GET', '/health', undefined, Math.min(this.readTimeoutMs, 3_000));
      return { ...data, backend: data.backend ?? 'http-bridge', ok: data.ok !== false };
    } catch (error) {
      return {
        ok: false,
        backend: 'http-bridge',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async applyPatch(patch: EditorPatch | EditorPatch[], options: ApplyPatchOptions = {}): Promise<ApplyPatchResult> {
    const patches = Array.isArray(patch) ? patch : [patch];
    if (patches.length === 0) throw new PatchInvalidError('At least one patch is required.');
    const result = await this.mutation<ApplyPatchResult>('POST', '/patch', {
      patches,
      expected_revision: options.expectedRevision,
      idempotency_key: options.idempotencyKey,
      source: options.source,
    });
    if (!result || result.ok !== true || typeof result.revision !== 'number') {
      throw new UncertainOutcomeError('Editor bridge returned an invalid patch response. Inspect recovery before retrying.');
    }
    return result;
  }

  async rollback(checkpointId: string, options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.mutation<RollbackResult>('POST', '/rollback', {
      checkpoint_id: checkpointId,
      expected_revision: options.expectedRevision,
    });
  }

  async listCheckpoints(): Promise<CheckpointInfo[]> {
    try {
      const { data } = await this.request<{ checkpoints: CheckpointInfo[] }>('GET', '/checkpoints', undefined, this.readTimeoutMs);
      return Array.isArray(data?.checkpoints) ? data.checkpoints : [];
    } catch (error) {
      if (error instanceof VizpexError) throw error;
      throw new BridgeUnavailableError(this.baseUrl, error);
    }
  }

  async createCheckpoint(label?: string, options: { expectedRevision?: number } = {}): Promise<CheckpointInfo> {
    return this.mutation<CheckpointInfo>('POST', '/checkpoints', { label, expected_revision: options.expectedRevision });
  }

  async undo(options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.mutation<RollbackResult>('POST', '/undo', { expected_revision: options.expectedRevision });
  }

  async redo(options: { expectedRevision?: number } = {}): Promise<RollbackResult> {
    return this.mutation<RollbackResult>('POST', '/redo', { expected_revision: options.expectedRevision });
  }

  async dryRun(patch: EditorPatch | EditorPatch[], options: { expectedRevision?: number } = {}): Promise<DryRunResult> {
    const patches = Array.isArray(patch) ? patch : [patch];
    const result = await this.mutation<DryRunResult>('POST', '/dry-run', {
      patches,
      expected_revision: options.expectedRevision,
    });
    if (!result || result.ok !== true) {
      throw new UncertainOutcomeError('Editor bridge returned an invalid dry-run response.');
    }
    return result;
  }
}
