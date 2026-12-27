import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerWebSocket } from 'ws';
import { HttpEditorAdapter } from '../src/adapter/http-adapter.js';
import { BridgeUnavailableError, PatchInvalidError, RevisionConflictError } from '../src/adapter/errors.js';
import { UncertainOutcomeError, VizpexError } from '../src/util/result.js';
import type { ApplyPatchResult, CheckpointInfo, EditorPatch, ProjectGraph, RollbackResult } from '../src/adapter/types.js';
import { createEmptyProjectGraph } from '../src/adapter/factory.js';
import { sleep } from './helpers.js';

interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
}

interface FakeReply {
  status?: number;
  /** JSON-serialisable body; ignored when `raw` is set. */
  body?: unknown;
  raw?: string;
  /** Delay before replying, used for timeout tests. */
  delayMs?: number;
  /** Destroy the socket instead of replying. */
  hangUp?: boolean;
  headers?: Record<string, string>;
}

const graph: ProjectGraph = createEmptyProjectGraph();
const checkpoint: CheckpointInfo = { id: 'ckpt_000001_abcdef', label: 'Manual', created_at: '2026-01-01T00:00:00.000Z', revision: 7, kind: 'manual' };
const rollback: RollbackResult = { ok: true, revision: 8, project_id: graph.project_id, restored_from: 'Manual', checkpoint_id: checkpoint.id };
const patchResult: ApplyPatchResult = {
  ok: true,
  revision: 8,
  project_id: graph.project_id,
  applied: 1,
  operations: ['marker.add'],
  changes: [{ op: 'marker.add', target_id: 'mrk_1' }],
};

class FakeBridge {
  server!: Server;
  wss!: WebSocketServer;
  requests: RecordedRequest[] = [];
  wsConnections: IncomingHttpHeaders[] = [];
  wsSockets = new Set<ServerWebSocket>();
  baseUrl = '';
  handler: ((request: RecordedRequest) => FakeReply | undefined) | null = null;

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ noServer: true });
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    this.server.on('upgrade', (req, socket, head) => {
      this.wsConnections.push({ ...req.headers });
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wsSockets.add(ws);
        ws.on('close', () => this.wsSockets.delete(ws));
        this.wss.emit('connection', ws, req);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = undefined;
    if (raw.trim() !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const recorded: RecordedRequest = { method: req.method ?? 'GET', path: url.pathname, headers: req.headers, body };
    this.requests.push(recorded);
    const reply = this.handler?.(recorded) ?? this.defaultReply(recorded);
    if (reply.hangUp) {
      req.socket.destroy();
      return;
    }
    if (reply.delayMs) await sleep(reply.delayMs);
    if (res.writableEnded || req.socket.destroyed) return;
    res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
  }

  private defaultReply(request: RecordedRequest): FakeReply {
    if (request.method === 'GET' && request.path === '/graph') return { body: graph };
    if (request.method === 'GET' && request.path === '/revision') return { body: { revision: 7, project_id: graph.project_id } };
    if (request.method === 'GET' && request.path === '/health') return { body: { ok: true, backend: 'fake-bridge', project_id: graph.project_id, revision: 7 } };
    if (request.method === 'POST' && request.path === '/patch') return { body: patchResult };
    if (request.method === 'POST' && request.path === '/dry-run') return { body: { ok: true, revision: 7, would_change: true, applied: 1, operations: ['marker.add'], summary: ['Add marker'], preview: graph } };
    if (request.method === 'GET' && request.path === '/checkpoints') return { body: { checkpoints: [checkpoint] } };
    if (request.method === 'POST' && request.path === '/checkpoints') return { body: checkpoint };
    if (request.method === 'POST' && request.path === '/rollback') return { body: rollback };
    if (request.method === 'POST' && request.path === '/undo') return { body: { ...rollback, restored_from: 'Before edit' } };
    if (request.method === 'POST' && request.path === '/redo') return { body: { ...rollback, restored_from: 'Redo: Before edit' } };
    return { status: 404, body: { code: 'NOT_FOUND', message: `No fake route for ${request.method} ${request.path}` } };
  }

  broadcast(payload: unknown): void {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const socket of this.wsSockets) socket.send(text);
  }

  async close(): Promise<void> {
    for (const socket of this.wsSockets) socket.terminate();
    this.wsSockets.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => {
      this.server.closeAllConnections?.();
      this.server.close(() => resolve());
    });
  }
}

const bridges: FakeBridge[] = [];
const adapters: HttpEditorAdapter[] = [];

async function startBridge(): Promise<FakeBridge> {
  const bridge = new FakeBridge();
  await bridge.start();
  bridges.push(bridge);
  return bridge;
}

function makeAdapter(bridge: FakeBridge, options: Partial<ConstructorParameters<typeof HttpEditorAdapter>[0]> = {}): HttpEditorAdapter {
  const adapter = new HttpEditorAdapter({ baseUrl: bridge.baseUrl, watch: false, ...options });
  adapters.push(adapter);
  return adapter;
}

const markerPatch: EditorPatch = { op: 'marker.add', marker: { time_sec: 1, name: 'Hook' } };

afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.close();
  for (const bridge of bridges.splice(0)) await bridge.close();
});

describe('HttpEditorAdapter — wire contract', () => {
  it('reads graph, revision, health and checkpoints with the bearer token', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { token: 'secret-token' });
    expect(adapter.kind).toBe('http-bridge');

    const fetched = await adapter.getProjectGraph();
    expect(fetched.project_id).toBe(graph.project_id);
    expect(fetched.sequences).toHaveLength(1);
    // Returned graphs are clones, not live references.
    fetched.sequences.length = 0;
    expect((await adapter.getProjectGraph()).sequences).toHaveLength(1);

    expect(await adapter.getRevision()).toBe(7);
    expect(await adapter.health()).toMatchObject({ ok: true, backend: 'fake-bridge', project_id: graph.project_id, revision: 7 });
    expect(await adapter.listCheckpoints()).toEqual([checkpoint]);

    expect(bridge.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /graph', 'GET /graph', 'GET /revision', 'GET /health', 'GET /checkpoints']);
    for (const request of bridge.requests) {
      expect(request.headers.authorization).toBe('Bearer secret-token');
      expect(request.headers.accept).toBe('application/json');
    }
    // Without a token no Authorization header is sent.
    const anonymous = makeAdapter(bridge);
    await anonymous.getRevision();
    expect(bridge.requests.at(-1)!.headers.authorization).toBeUndefined();
  });

  it('posts patches with the full mutation envelope and returns the bridge result', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { token: 'tok' });
    const result = await adapter.applyPatch(markerPatch, { expectedRevision: 7, idempotencyKey: 'idem-1', source: 'unit-test' });
    expect(result).toEqual(patchResult);
    const request = bridge.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/patch');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.body).toEqual({ patches: [markerPatch], expected_revision: 7, idempotency_key: 'idem-1', source: 'unit-test' });

    // An array of patches is sent as-is; omitted options are sent as undefined (dropped in JSON).
    await adapter.applyPatch([markerPatch, markerPatch]);
    expect(bridge.requests[1]!.body).toEqual({ patches: [markerPatch, markerPatch] });

    // Empty patch batches never reach the bridge.
    await expect(adapter.applyPatch([])).rejects.toBeInstanceOf(PatchInvalidError);
    expect(bridge.requests).toHaveLength(2);
  });

  it('sends rollback, checkpoint, undo, redo and dry-run commands', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);

    expect(await adapter.createCheckpoint('Manual', { expectedRevision: 7 })).toEqual(checkpoint);
    expect(await adapter.rollback(checkpoint.id, { expectedRevision: 7 })).toEqual(rollback);
    expect(await adapter.undo({ expectedRevision: 7 })).toMatchObject({ ok: true, revision: 8, restored_from: 'Before edit' });
    expect(await adapter.redo({ expectedRevision: 7 })).toMatchObject({ ok: true, revision: 8, restored_from: 'Redo: Before edit' });
    const dry = await adapter.dryRun(markerPatch, { expectedRevision: 7 });
    expect(dry).toMatchObject({ ok: true, revision: 7, would_change: true, preview: { project_id: graph.project_id } });

    const byPath = Object.fromEntries(bridge.requests.map((r) => [`${r.method} ${r.path}`, r.body]));
    expect(byPath['POST /checkpoints']).toEqual({ label: 'Manual', expected_revision: 7 });
    expect(byPath['POST /rollback']).toEqual({ checkpoint_id: checkpoint.id, expected_revision: 7 });
    expect(byPath['POST /undo']).toEqual({ expected_revision: 7 });
    expect(byPath['POST /redo']).toEqual({ expected_revision: 7 });
    expect(byPath['POST /dry-run']).toEqual({ patches: [markerPatch], expected_revision: 7 });
  });

  it('treats a non-array checkpoints payload as an empty list', async () => {
    const bridge = await startBridge();
    bridge.handler = () => ({ body: { checkpoints: 'nope' } });
    const adapter = makeAdapter(bridge);
    expect(await adapter.listCheckpoints()).toEqual([]);
  });
});

describe('HttpEditorAdapter — error mapping', () => {
  it('maps 409 and REVISION_CONFLICT responses to RevisionConflictError', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);

    bridge.handler = () => ({ status: 409, body: { ok: false, code: 'REVISION_CONFLICT', message: 'stale', details: { expected_revision: 3, actual_revision: 9 } } });
    const detailed = await adapter.applyPatch(markerPatch, { expectedRevision: 3 }).catch((e) => e);
    expect(detailed).toBeInstanceOf(RevisionConflictError);
    expect(detailed).toMatchObject({ code: 'REVISION_CONFLICT', details: { expected_revision: 3, actual_revision: 9 } });

    // Plain 409 without envelope details still maps to a revision conflict with -1 markers.
    bridge.handler = () => ({ status: 409, raw: 'conflict' });
    await expect(adapter.applyPatch(markerPatch, { expectedRevision: 4 })).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
      details: { expected_revision: -1, actual_revision: -1 },
    });

    // A 409 carrying a different explicit code is surfaced as a definitive rejection, not a conflict.
    bridge.handler = () => ({ status: 409, body: { code: 'STALE', details: { actual_revision: 12 } } });
    const stale = await adapter.applyPatch(markerPatch).catch((e) => e);
    expect(stale).toBeInstanceOf(VizpexError);
    expect(stale).not.toBeInstanceOf(UncertainOutcomeError);
    expect(stale).toMatchObject({ code: 'STALE', details: { actual_revision: 12 } });
    await expect(adapter.applyPatch(markerPatch)).rejects.not.toBeInstanceOf(RevisionConflictError);
  });

  it('treats 5xx responses, invalid 2xx bodies and dropped connections as uncertain outcomes', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);

    bridge.handler = () => ({ status: 500, body: { code: 'PATCH_INVALID', message: 'server exploded' } });
    const serverError = await adapter.applyPatch(markerPatch).catch((e) => e);
    expect(serverError).toBeInstanceOf(UncertainOutcomeError);
    expect(serverError).toMatchObject({ code: 'HOST_RECOVERY_REQUIRED', uncertain: true, details: { status: 500, code: 'PATCH_INVALID' } });

    bridge.handler = () => ({ status: 503, raw: 'upstream unavailable' });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);

    // 200 with ok:false is not a trustworthy success.
    bridge.handler = () => ({ body: { ok: false, message: 'hmm' } });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);

    // 200 with a non-numeric revision is invalid.
    bridge.handler = () => ({ body: { ok: true, revision: 'eight' } });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);

    // 200 with non-JSON body is invalid.
    bridge.handler = () => ({ raw: '<html>gateway</html>' });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);

    // 204 empty body is invalid.
    bridge.handler = () => ({ status: 204, raw: '' });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);

    // Dry-run also requires ok === true.
    bridge.handler = () => ({ body: { ok: false } });
    const dryError = await adapter.dryRun(markerPatch).catch((e) => e);
    expect(dryError).toBeInstanceOf(UncertainOutcomeError);

    // Socket destroyed mid-request.
    bridge.handler = () => ({ hangUp: true });
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);
    await expect(adapter.createCheckpoint('x')).rejects.toBeInstanceOf(UncertainOutcomeError);
    await expect(adapter.rollback('ckpt_1')).rejects.toBeInstanceOf(UncertainOutcomeError);
    await expect(adapter.undo()).rejects.toBeInstanceOf(UncertainOutcomeError);
    await expect(adapter.redo()).rejects.toBeInstanceOf(UncertainOutcomeError);
  });

  it('turns slow mutations into uncertain outcomes using mutationTimeoutMs', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { mutationTimeoutMs: 60, readTimeoutMs: 2_000 });
    bridge.handler = () => ({ delayMs: 400, body: patchResult });
    const started = Date.now();
    const error = await adapter.applyPatch(markerPatch).catch((e) => e);
    expect(error).toBeInstanceOf(UncertainOutcomeError);
    expect(error.details).toMatchObject({ path: '/patch' });
    expect(Date.now() - started).toBeLessThan(350);

    // Reads use readTimeoutMs and surface as bridge-unavailable when they time out mid-flight.
    bridge.handler = () => ({ delayMs: 400, body: graph });
    const fastRead = makeAdapter(bridge, { readTimeoutMs: 60 });
    await expect(fastRead.getProjectGraph()).rejects.toMatchObject({ code: 'BRIDGE_UNAVAILABLE' });
  });

  it('preserves definitive rejection codes from 4xx responses', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);

    for (const [status, code] of [
      [400, 'PATCH_INVALID'],
      [404, 'NOT_FOUND'],
      [409, 'IDEMPOTENCY_KEY_REUSED'],
      [422, 'NO_CHECKPOINT'],
    ] as const) {
      bridge.handler = () => ({ status, body: { ok: false, applied: false, code, message: `rejected with ${code}`, details: { field: 'x' } } });
      const error = await adapter.applyPatch(markerPatch).catch((e) => e);
      expect(error).toBeInstanceOf(VizpexError);
      expect(error).not.toBeInstanceOf(UncertainOutcomeError);
      expect(error).not.toBeInstanceOf(RevisionConflictError);
      expect(error).toMatchObject({ code, message: `rejected with ${code}`, details: { field: 'x' } });
    }

    // NO_CHECKPOINT from undo surfaces with its code.
    bridge.handler = () => ({ status: 400, body: { code: 'NO_CHECKPOINT', message: 'Nothing to undo' } });
    await expect(adapter.undo()).rejects.toMatchObject({ code: 'NO_CHECKPOINT' });

    // 404/405 with an unknown code means the bridge does not implement the route.
    for (const status of [404, 405]) {
      bridge.handler = () => ({ status, body: { message: 'route not found' } });
      const error = await adapter.rollback('ckpt_1').catch((e) => e);
      expect(error).toBeInstanceOf(VizpexError);
      expect(error).not.toBeInstanceOf(UncertainOutcomeError);
      expect(error).toMatchObject({ code: 'UNSUPPORTED_BY_BRIDGE', details: { path: '/rollback', status } });
    }

    // Other 4xx errors keep their code and are never uncertain.
    bridge.handler = () => ({ status: 429, body: { code: 'RATE_LIMITED', message: 'slow down' } });
    const rateLimited = await adapter.applyPatch(markerPatch).catch((e) => e);
    expect(rateLimited).toBeInstanceOf(VizpexError);
    expect(rateLimited).not.toBeInstanceOf(UncertainOutcomeError);
    expect(rateLimited).toMatchObject({ code: 'RATE_LIMITED' });

    // A 4xx without JSON body and without a specific code still fails deterministically.
    bridge.handler = () => ({ status: 400, raw: 'bad request' });
    const plain = await adapter.applyPatch(markerPatch).catch((e) => e);
    expect(plain).not.toBeInstanceOf(UncertainOutcomeError);
    expect(plain).toMatchObject({ code: 'BRIDGE_REJECTED' });
  });
});

describe('HttpEditorAdapter — read failures', () => {
  it('reports BRIDGE_UNAVAILABLE when the bridge is not running', async () => {
    const bridge = await startBridge();
    const deadUrl = bridge.baseUrl;
    await bridge.close();
    bridges.pop();
    const adapter = new HttpEditorAdapter({ baseUrl: deadUrl, watch: false, readTimeoutMs: 1_000, mutationTimeoutMs: 1_000 });
    adapters.push(adapter);

    const error = await adapter.getProjectGraph().catch((e) => e);
    expect(error).toBeInstanceOf(BridgeUnavailableError);
    expect(error).toMatchObject({ code: 'BRIDGE_UNAVAILABLE', details: { url: deadUrl } });
    await expect(adapter.getRevision()).rejects.toMatchObject({ code: 'BRIDGE_UNAVAILABLE', details: { url: deadUrl } });

    const health = await adapter.health();
    expect(health).toMatchObject({ ok: false, backend: 'http-bridge' });
    expect(health.detail).toMatch(/not reachable|fetch failed|ECONNREFUSED/i);

    // A mutation against a dead bridge is uncertain: the request may have been sent.
    await expect(adapter.applyPatch(markerPatch)).rejects.toBeInstanceOf(UncertainOutcomeError);
    // Reads of checkpoints are wrapped as BRIDGE_UNAVAILABLE as well.
    await expect(adapter.listCheckpoints()).rejects.toMatchObject({ code: 'BRIDGE_UNAVAILABLE' });
  });

  it('rejects a /revision response without a numeric revision and maps /health details', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);
    bridge.handler = (req) => {
      if (req.path === '/revision') return { body: { project_id: 'x' } };
      if (req.path === '/health') return { status: 200, body: { ok: false, detail: 'bridge warming up' } };
      return undefined;
    };
    await expect(adapter.getRevision()).rejects.toMatchObject({ code: 'BRIDGE_UNAVAILABLE' });
    expect(await adapter.health()).toEqual({ ok: false, backend: 'http-bridge', detail: 'bridge warming up' });
  });

  it('preserves revision conflicts raised by reads', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge);
    bridge.handler = () => ({ status: 409, body: { code: 'REVISION_CONFLICT', details: { expected_revision: 1, actual_revision: 2 } } });
    await expect(adapter.getProjectGraph()).rejects.toBeInstanceOf(RevisionConflictError);
  });
});

describe('HttpEditorAdapter — WebSocket revision stream', () => {
  it('absorbs asynchronous errors when closing a connecting socket', async () => {
    class ConnectingSocket extends EventEmitter {
      close() {
        queueMicrotask(() => this.emit('error', new Error('closed before connection')));
      }
    }
    const adapter = new HttpEditorAdapter({
      baseUrl: 'http://127.0.0.1:1',
      watch: true,
      WebSocketImpl: ConnectingSocket as never,
    });
    adapter.close();
    await Promise.resolve();
  });

  async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
    const started = Date.now();
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
      await sleep(15);
    }
  }

  it('connects with the bearer token and dispatches revision events', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { token: 'ws-secret', watch: true });
    const received: number[] = [];
    const unsubscribe = adapter.onRevision((revision) => received.push(revision));
    const failing = adapter.onRevision(() => {
      throw new Error('listener boom');
    });

    await waitFor(() => bridge.wsConnections.length === 1);
    expect(bridge.wsConnections[0]!.authorization).toBe('Bearer ws-secret');
    await waitFor(() => bridge.wsSockets.size === 1);

    bridge.broadcast({ type: 'revision', revision: 8 });
    bridge.broadcast({ type: 'revision', revision: 9 });
    await waitFor(() => received.length === 2);
    expect(received).toEqual([8, 9]);
    expect(adapter.lastWebSocketRevision).toBe(9);

    // Malformed payloads and payloads without a numeric revision are ignored.
    bridge.broadcast('not json at all');
    bridge.broadcast({ type: 'revision', revision: '10' });
    bridge.broadcast({ type: 'ping' });
    bridge.broadcast({ revision: 10 });
    await waitFor(() => adapter.lastWebSocketRevision === 10);
    bridge.broadcast({ revision: 'NaN' });
    await sleep(40);
    expect(received).toEqual([8, 9, 10]);

    unsubscribe();
    failing();
    bridge.broadcast({ type: 'revision', revision: 11 });
    await waitFor(() => adapter.lastWebSocketRevision === 11);
    expect(received).toEqual([8, 9, 10]);

    adapter.close();
    await waitFor(() => bridge.wsSockets.size === 0);
  });

  it('does not connect when watch is false', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { watch: false });
    await sleep(80);
    expect(bridge.wsConnections).toHaveLength(0);
    expect(adapter.lastWebSocketRevision).toBeNull();
  });

  it('reconnects with backoff after the socket drops and stops after close()', async () => {
    const bridge = await startBridge();
    const adapter = makeAdapter(bridge, { watch: true });
    const received: number[] = [];
    adapter.onRevision((revision) => received.push(revision));
    await waitFor(() => bridge.wsSockets.size === 1);
    expect(bridge.wsConnections).toHaveLength(1);

    // Server drops the connection: the adapter retries after the first backoff (~1s).
    for (const socket of bridge.wsSockets) socket.terminate();
    bridge.wsSockets.clear();
    await waitFor(() => bridge.wsConnections.length >= 2, 4_000);
    await waitFor(() => bridge.wsSockets.size === 1, 4_000);
    bridge.broadcast({ revision: 12 });
    await waitFor(() => received.includes(12));

    adapter.close();
    await waitFor(() => bridge.wsSockets.size === 0, 1_500);
    const attempts = bridge.wsConnections.length;
    // Give any stray reconnect timer a chance to fire; closed adapters must stay silent.
    await sleep(1_200);
    expect(bridge.wsConnections.length).toBe(attempts);
  });

  it('keeps retrying when the WebSocket handshake hangs up', async () => {
    const bridge = await startBridge();
    // Reject upgrades before they reach the WebSocket server.
    bridge.server.removeAllListeners('upgrade');
    let upgrades = 0;
    bridge.server.on('upgrade', (_req, socket) => {
      upgrades += 1;
      socket.destroy();
    });
    const adapter = makeAdapter(bridge, { watch: true });
    await waitFor(() => upgrades >= 2, 4_000);
    adapter.close();
    const seen = upgrades;
    await sleep(1_200);
    expect(upgrades).toBe(seen);
  });
});
