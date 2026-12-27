import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createGateway, type VizpexGateway } from '../src/gateway/gateway.js';
import { createVizpexServer } from '../src/server.js';
import { LocalEditorAdapter } from '../src/adapter/local-adapter.js';
import type { EditorAdapter, ProjectGraph } from '../src/adapter/types.js';
import { createEmptyProjectGraph } from '../src/adapter/factory.js';
import { ToolRegistry } from '../src/registry/registry.js';
import { tool } from '../src/registry/define.js';
import { HostRecoveryRequiredError, RecoveryManager } from '../src/safety/recovery.js';
import { UncertainOutcomeError } from '../src/util/result.js';
import type { CapabilityProfile } from '../src/config.js';
import { makeTempDir, removeTempDir, testConfig } from './helpers.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of tempDirs.splice(0)) await removeTempDir(dir);
});

async function testGateway(
  options: {
    env?: Record<string, string | undefined>;
    profile?: CapabilityProfile;
    adapter?: EditorAdapter;
    registry?: ToolRegistry;
  } = {},
): Promise<{ dir: string; gateway: VizpexGateway; adapter: EditorAdapter }> {
  const dir = await makeTempDir('vizpex-gw-');
  tempDirs.push(dir);
  const config = testConfig(dir, options.env, { profile: options.profile });
  const gateway = createGateway(config, {
    ...(options.adapter ? { adapter: options.adapter } : {}),
    ...(options.registry ? { registry: options.registry } : {}),
  });
  cleanups.push(() => {
    const adapter = gateway.adapter as unknown as { close?: () => void };
    adapter.close?.();
  });
  return { dir, gateway, adapter: gateway.adapter };
}

async function readGraph(adapter: EditorAdapter): Promise<ProjectGraph> {
  return adapter.getProjectGraph();
}

/** Adapter wrapper that can simulate lost responses, transport failures and inconsistent readbacks. */
class FlakyAdapter implements EditorAdapter {
  readonly kind = 'flaky-test';
  readonly inner = new LocalEditorAdapter();
  private mode: 'none' | 'uncertain-before' | 'uncertain-after' | 'boom-before' = 'none';
  private revisionQueue: number[] = [];
  private failGraphReadAt: number | null = null;
  private graphReads = 0;
  applyCalls = 0;

  armUncertain(beforeApply: boolean): void {
    this.mode = beforeApply ? 'uncertain-before' : 'uncertain-after';
  }
  armBoom(): void {
    this.mode = 'boom-before';
  }
  queueGraphRevision(...revisions: number[]): void {
    this.revisionQueue.push(...revisions);
  }
  failGraphReadOnCall(callNumber: number): void {
    this.failGraphReadAt = callNumber;
    this.graphReads = 0;
  }

  async getProjectGraph(): Promise<ProjectGraph> {
    this.graphReads += 1;
    if (this.failGraphReadAt !== null && this.graphReads === this.failGraphReadAt) {
      this.failGraphReadAt = null;
      throw new Error('simulated readback failure');
    }
    const graph = await this.inner.getProjectGraph();
    if (this.revisionQueue.length > 0) {
      const revision = this.revisionQueue.shift()!;
      return { ...graph, revision };
    }
    return graph;
  }
  getRevision(): Promise<number> {
    return this.inner.getRevision();
  }
  health() {
    return this.inner.health();
  }
  async applyPatch(...args: Parameters<EditorAdapter['applyPatch']>) {
    this.applyCalls += 1;
    const mode = this.mode;
    this.mode = 'none';
    if (mode === 'boom-before') throw new Error('simulated transport bug');
    if (mode === 'uncertain-before') throw new UncertainOutcomeError('simulated bridge timeout', { path: '/patch' });
    if (mode === 'uncertain-after') {
      await this.inner.applyPatch(...args);
      throw new UncertainOutcomeError('simulated lost response after commit', { path: '/patch' });
    }
    return this.inner.applyPatch(...args);
  }
  createCheckpoint(...args: Parameters<NonNullable<EditorAdapter['createCheckpoint']>>) {
    return this.inner.createCheckpoint(...args);
  }
  listCheckpoints() {
    return this.inner.listCheckpoints();
  }
  rollback(...args: Parameters<NonNullable<EditorAdapter['rollback']>>) {
    return this.inner.rollback(...args);
  }
  undo(...args: Parameters<NonNullable<EditorAdapter['undo']>>) {
    return this.inner.undo(...args);
  }
  redo(...args: Parameters<NonNullable<EditorAdapter['redo']>>) {
    return this.inner.redo(...args);
  }
  dryRun(...args: Parameters<NonNullable<EditorAdapter['dryRun']>>) {
    return this.inner.dryRun(...args);
  }
}

describe('VizpexGateway — invoke pipeline', () => {
  it('invokes read-only tools with and without the vizpex. prefix', async () => {
    const { gateway } = await testGateway();
    const info = await gateway.invokeTool({ tool: 'vizpex.system.info', arguments: {} });
    expect(info).toMatchObject({
      ok: true,
      tool: 'vizpex.system.info',
      name: '@vizpex/mcp-server',
      profile: 'editor',
      allow_admin: false,
      adapter: 'local',
      registry: { total: 855, searchable: 855, always_on_excluded: 5 },
      default_preset: 'social.reels_tiktok_shorts',
    });
    expect(info.always_on_tools).toEqual([
      'vizpex.verify_connection',
      'vizpex.get_state_snapshot',
      'vizpex.audit_timeline',
      'vizpex.search_tools',
      'vizpex.invoke_tool',
    ]);
    expect(typeof info.duration_ms).toBe('number');
    expect(info.post_edit_readback).toBeUndefined();

    // Aliases without the prefix resolve as well; whitespace is trimmed.
    const revision = await gateway.invokeTool({ tool: '  project.get_revision  ' });
    expect(revision).toMatchObject({ ok: true, tool: 'vizpex.project.get_revision', revision: 1, project_id: expect.stringMatching(/^prj_/) });

    const recommend = await gateway.invokeTool({ tool: 'vizpex.presets.recommend', arguments: { platform: 'uk_broadcast' } });
    expect(recommend).toMatchObject({ ok: true, recommended_preset_id: 'broadcast.bbc', preset: { id: 'broadcast.bbc' } });

    const lint = await gateway.invokeTool({ tool: 'vizpex.captions.lint', arguments: { preset: 'reels' } });
    expect(lint).toMatchObject({ ok: true, revision: 1, report: { preset_id: 'social.reels_tiktok_shorts', ok: true, warnings: [{ code: 'captions.empty' }] } });
  });

  it('returns structured failures for empty names, unknown tools and bad argument shapes', async () => {
    const { gateway } = await testGateway();
    const empty = await gateway.invokeTool({ tool: '   ' });
    expect(empty).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(empty.tool).toBeUndefined();

    const unknown = await gateway.invokeTool({ tool: 'vizpex.clip.add_typo' });
    expect(unknown).toMatchObject({ ok: false, code: 'TOOL_NOT_FOUND', tool: 'vizpex.clip.add_typo' });
    expect((unknown.details as any).requested).toBe('vizpex.clip.add_typo');
    expect(Array.isArray((unknown.details as any).suggestions)).toBe(true);
    expect((unknown.details as any).suggestions.length).toBeGreaterThan(0);
    expect((unknown.details as any).suggestions.every((s: string) => s.startsWith('vizpex.'))).toBe(true);
    // A one-character typo of a real tool still suggests the intended tools.
    expect((unknown.details as any).suggestions).toContain('vizpex.clip.add');
    const typoSequence = await gateway.invokeTool({ tool: 'vizpex.sequence.creat' });
    expect((typoSequence.details as any).suggestions).toContain('vizpex.sequence.create');
    const typoDomain = await gateway.invokeTool({ tool: 'vizpex.captons.lint' });
    expect((typoDomain.details as any).suggestions.length).toBeGreaterThan(0);
    const nonsense = await gateway.invokeTool({ tool: 'zzz.qqq.www' });
    expect(nonsense).toMatchObject({ ok: false, code: 'TOOL_NOT_FOUND', details: { requested: 'zzz.qqq.www', suggestions: [] } });

    const arrayArgs = await gateway.invokeTool({ tool: 'vizpex.project.get_revision', arguments: [] as never });
    expect(arrayArgs).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS', message: expect.stringContaining('JSON object') });

    const stringArgs = await gateway.invokeTool({ tool: 'vizpex.project.get_revision', arguments: 'nope' as never });
    expect(stringArgs).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });

    // Unknown arguments are rejected by schemas with additionalProperties: false.
    const extraArg = await gateway.invokeTool({ tool: 'vizpex.project.get_revision', arguments: { bogus: true } });
    expect(extraArg).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS', tool: 'vizpex.project.get_revision' });
    expect((extraArg.details as any).issues[0]).toContain('bogus');
  });

  it('enforces schema validation and fills defaults before invoking handlers', async () => {
    const { gateway, adapter } = await testGateway();
    const missing = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { expected_revision: 1 } });
    expect(missing).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS', tool: 'vizpex.clip.add' });
    expect((missing.details as any).issues).toEqual(expect.arrayContaining(['arguments.name is required.', 'arguments.start_sec is required.', 'arguments.end_sec is required.']));

    const wrongType = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'X', fps: 'fast', expected_revision: 1 } });
    expect(wrongType).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect((wrongType.details as any).issues.join(' ')).toContain('fps');

    const badEnum = await gateway.invokeTool({
      tool: 'vizpex.clip.add',
      arguments: { name: 'Clip', start_sec: 0, end_sec: 1, media_kind: 'hologram', expected_revision: 1 },
    });
    expect(badEnum).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });

    // Nothing reached the adapter for rejected calls.
    expect((await readGraph(adapter)).revision).toBe(1);

    // Defaults apply: media_kind defaults to video and lands on V1.
    const created = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Defaulted', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    expect(created).toMatchObject({ ok: true, revision: 2, post_edit_readback: { verified: true, revision: 2, reported_revision: 2 } });
    const graph = await readGraph(adapter);
    const clip = graph.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
    expect(clip).toMatchObject({ name: 'Defaulted', media_kind: 'video', enabled: true });
    expect(created.clip).toMatchObject({ id: clip.id, media_kind: 'video', track_name: 'V1' });
  });
});

describe('VizpexGateway — revision guard and readback', () => {
  it('requires expected_revision for project mutations and reports the current revision', async () => {
    const { gateway, adapter } = await testGateway();
    const missing = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Second' } });
    expect(missing).toMatchObject({
      ok: false,
      code: 'EXPECTED_REVISION_REQUIRED',
      tool: 'vizpex.sequence.create',
      details: { tool: 'vizpex.sequence.create', current_revision: 1 },
    });

    for (const bad of [0, -3, 1.5, '1', null, true]) {
      const result = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Second', expected_revision: bad } });
      expect(result, String(bad)).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
      expect((result.details as any).issues.join(' ')).toMatch(/expected_revision/);
    }

    // Read-only and filesystem tools do not accept expected_revision.
    const onReadonly = await gateway.invokeTool({ tool: 'vizpex.project.get_revision', arguments: { expected_revision: 1 } });
    expect(onReadonly).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(onReadonly.message).toContain('does not accept expected_revision');

    const onFilesystem = await gateway.invokeTool({ tool: 'vizpex.checkpoint.create', arguments: { label: 'x', expected_revision: 1 } });
    // checkpoint.create is a filesystem tool with an optional revision guard declared in its schema.
    expect(onFilesystem.ok).toBe(true);

    // The missing-revision attempt did not change the project.
    expect((await readGraph(adapter)).revision).toBe(1);
  });

  it('rejects stale revisions with REVISION_CONFLICT without applying the edit', async () => {
    const { gateway, adapter } = await testGateway();
    const created = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Second', expected_revision: 1 } });
    expect(created).toMatchObject({ ok: true, revision: 2, applied: 1, operations: ['sequence.create'] });
    expect(created).toMatchObject({ execution_target: 'simulated-project', execution_warning: expect.stringContaining('no Premiere timeline') });
    expect(created.sequence_id).toBeDefined();
    expect(created.post_edit_readback).toMatchObject({
      verified: true,
      revision: 2,
      reported_revision: 2,
      active_sequence_id: created.sequence_id,
      active_sequence_track_count: 3,
      active_sequence_clip_count: 0,
    });
    expect(created.readback).toMatchObject({ revision: 2, active_sequence_id: created.sequence_id });

    const stale = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Third', expected_revision: 1 } });
    expect(stale).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      tool: 'vizpex.sequence.create',
      details: { expected_revision: 1, actual_revision: 2 },
    });
    const graph = await readGraph(adapter);
    expect(graph.sequences).toHaveLength(2);
    expect(graph.revision).toBe(2);

    // Chaining with the returned revision succeeds.
    const third = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Third', expected_revision: 2 } });
    expect(third).toMatchObject({ ok: true, revision: 3, post_edit_readback: { verified: true, revision: 3 } });
  });

  it('attaches readback details for clips, markers and captions', async () => {
    const { gateway, adapter } = await testGateway();
    const seqId = (await readGraph(adapter)).sequences[0]!.id;
    const clip = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'A', start_sec: 0, end_sec: 3, expected_revision: 1 } });
    expect(clip).toMatchObject({ ok: true, revision: 2, post_edit_readback: { active_sequence_clip_count: 1, active_sequence_duration_sec: 3, caption_cue_count: 0 } });
    expect(clip.clip_id).toMatch(/^clip_/);

    const keyframe = await gateway.invokeTool({
      tool: 'vizpex.keyframe.set',
      arguments: { clip_id: clip.clip_id, property: 'scale', time_sec: 0.5, value: 1.25, expected_revision: 2 },
    });
    expect(keyframe).toMatchObject({ ok: true, revision: 3, post_edit_readback: { verified: true, revision: 3 } });

    const marker = await gateway.invokeTool({ tool: 'vizpex.marker.add', arguments: { time_sec: 1, name: 'Hook', expected_revision: 3 } });
    expect(marker).toMatchObject({ ok: true, revision: 4, post_edit_readback: { verified: true } });

    const cues = await gateway.invokeTool({
      tool: 'vizpex.captions.replace_cues',
      arguments: {
        cues: [
          { start_sec: 0, end_sec: 0.8, text: 'Make it fast' },
          { start_sec: 1, end_sec: 1.8, text: 'Keep it clean' },
        ],
        expected_revision: 4,
      },
    });
    expect(cues).toMatchObject({ ok: true, revision: 5, post_edit_readback: { caption_cue_count: 2, verified: true } });

    const snapshot = await gateway.getStateSnapshot();
    expect(snapshot).toMatchObject({ execution_target: 'simulated-project', execution_warning: expect.stringContaining('not the Premiere timeline') });
    expect(snapshot).toMatchObject({
      ok: true,
      project: { id: expect.stringMatching(/^prj_/), revision: 5, active_sequence_id: seqId },
      captions: { track_count: 1, cue_count: 2, language: 'en' },
      recovery: { blocked: false, pending_count: 0, pending_hints: [] },
    });
    expect((snapshot as any).graph).toBeUndefined();

    const withGraph = await gateway.getStateSnapshot({ includeGraph: true });
    expect((withGraph as any).graph.sequences[0].tracks.flatMap((t: any) => t.clips)).toHaveLength(1);

    const audit = await gateway.auditTimeline({ preset: 'reels' });
    expect(audit).toMatchObject({ ok: true, preset_id: 'social.reels_tiktok_shorts', sequence_id: seqId, revision: 5, errors: 0 });
    expect(audit.checked.caption_cues).toBe(2);
  });

  it('passes through tool-level failures and wraps adapter errors with context', async () => {
    const { gateway, adapter } = await testGateway();
    const notFound = await gateway.invokeTool({ tool: 'vizpex.clip.remove', arguments: { clip_id: 'clip_missing', expected_revision: 1 } });
    expect(notFound).toMatchObject({ ok: false, code: 'NOT_FOUND', tool: 'vizpex.clip.remove' });
    expect(typeof notFound.duration_ms).toBe('number');

    const invalid = await gateway.invokeTool({ tool: 'vizpex.sequence.activate', arguments: { sequence_id: 'seq_missing', expected_revision: 1 } });
    expect(invalid).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect((await readGraph(adapter)).revision).toBe(1);

    // A real-world scenario returned as ok:false by a tool handler is passed through untouched apart from envelope fields.
    const lint = await gateway.invokeTool({ tool: 'vizpex.captions.lint', arguments: { preset: 'dcmp' } });
    expect(lint.ok).toBe(true);
    expect(typeof lint.duration_ms).toBe('number');
  });

  it('replays an identical retried mutation instead of applying it twice', async () => {
    const { gateway, adapter } = await testGateway();
    const args = { name: 'Retry me', start_sec: 0, end_sec: 2, expected_revision: 1 };
    const first = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: args });
    expect(first).toMatchObject({ ok: true, revision: 2, applied: 1 });
    expect(first.replayed).toBeUndefined();

    // The exact same call (same derived idempotency key) replays the stored result.
    const replay = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: args });
    expect(replay).toMatchObject({ ok: true, revision: 2, replayed: true, clip_id: first.clip_id, post_edit_readback: { verified: true, revision: 2 } });
    expect((await readGraph(adapter)).sequences[0]!.tracks.flatMap((t) => t.clips)).toHaveLength(1);

    // A caller-supplied key pins the retry even if the revision moved in between.
    const keyed = await gateway.invokeTool({
      tool: 'vizpex.marker.add',
      arguments: { time_sec: 1, name: 'Keyed', expected_revision: 2 },
      idempotency_key: 'caller-key-1',
    });
    expect(keyed).toMatchObject({ ok: true, revision: 3 });
    const keyedReplay = await gateway.invokeTool({
      tool: 'vizpex.marker.add',
      arguments: { time_sec: 1, name: 'Keyed', expected_revision: 2 },
      idempotency_key: 'caller-key-1',
    });
    expect(keyedReplay).toMatchObject({ ok: true, revision: 3, replayed: true });
    expect((await readGraph(adapter)).sequences[0]!.markers).toHaveLength(1);

    // Reusing the key for a different call is rejected by the adapter.
    const reused = await gateway.invokeTool({
      tool: 'vizpex.marker.add',
      arguments: { time_sec: 2, name: 'Different', expected_revision: 3 },
      idempotency_key: 'caller-key-1',
    });
    expect(reused).toMatchObject({ ok: false, code: 'IDEMPOTENCY_KEY_REUSED', tool: 'vizpex.marker.add' });
    expect((await readGraph(adapter)).revision).toBe(3);
  });

  it('detects post-edit readback mismatches and readback failures', async () => {
    const flaky = new FlakyAdapter();
    const { gateway } = await testGateway({ adapter: flaky });

    // The tool handler sees revision 99 in its readback while the gateway readback returns the true revision 2.
    flaky.queueGraphRevision(99);
    const mismatch = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Mismatch', start_sec: 0, end_sec: 1, expected_revision: 1 } });
    expect(mismatch).toMatchObject({
      ok: false,
      code: 'READBACK_MISMATCH',
      tool: 'vizpex.clip.add',
      details: { readback: { verified: false, revision: 2, reported_revision: 99 } },
    });
    expect(mismatch.revision).toBe(99);
    expect((await flaky.getProjectGraph()).revision).toBe(2);

    // First graph read (inside the tool handler) succeeds; the gateway's readback is the second read and fails.
    flaky.failGraphReadOnCall(2);
    const failed = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Readback fails', start_sec: 1, end_sec: 2, expected_revision: 2 } });
    expect(failed).toMatchObject({ ok: false, code: 'READBACK_FAILED', tool: 'vizpex.clip.add', revision: 3 });
    expect(failed.message).toContain('simulated readback failure');
    expect(failed.post_edit_readback).toBeUndefined();
    expect((await flaky.getProjectGraph()).revision).toBe(3);

    // Generic adapter errors are surfaced as TOOL_EXECUTION_FAILED (never as success).
    flaky.armBoom();
    const boom = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Boom', start_sec: 2, end_sec: 3, expected_revision: 3 } });
    expect(boom).toMatchObject({ ok: false, code: 'TOOL_EXECUTION_FAILED', tool: 'vizpex.clip.add' });
    expect((boom.details as any).tool).toBe('vizpex.clip.add');
    expect(boom.message).toContain('simulated transport bug');
  });

  it('rejects broken tool contracts from custom handlers', async () => {
    const registry = new ToolRegistry();
    registry.register(
      tool('vizpex.demo.returns_null', {
        title: 'Null result',
        summary: 'Returns null.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        handler: async () => null as never,
      }),
    );
    registry.register(
      tool('vizpex.demo.returns_garbage', {
        title: 'Garbage result',
        summary: 'Returns a string.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        handler: async () => 'ok' as never,
      }),
    );
    registry.register(
      tool('vizpex.demo.fails_without_code', {
        title: 'Fails without code',
        summary: 'Returns ok:false without a code.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        handler: async () => ({ ok: false }),
      }),
    );
    registry.register(
      tool('vizpex.demo.throws_raw', {
        title: 'Throws raw',
        summary: 'Throws an Error.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        handler: async () => {
          throw new Error('raw boom');
        },
      }),
    );
    registry.register(
      tool('vizpex.demo.void_result', {
        title: 'Empty result',
        summary: 'Returns ok:true.',
        input_schema: { type: 'object', properties: { value: { type: 'number', default: 7 } }, additionalProperties: false },
        handler: async (args) => ({ ok: true, received: args.value }),
      }),
    );
    const { gateway } = await testGateway({ registry });

    const nul = await gateway.invokeTool({ tool: 'vizpex.demo.returns_null' });
    expect(nul).toMatchObject({ ok: false, code: 'TOOL_CONTRACT_VIOLATION', tool: 'vizpex.demo.returns_null' });
    const garbage = await gateway.invokeTool({ tool: 'vizpex.demo.returns_garbage' });
    expect(garbage).toMatchObject({ ok: false, code: 'TOOL_CONTRACT_VIOLATION' });
    const noCode = await gateway.invokeTool({ tool: 'vizpex.demo.fails_without_code' });
    expect(noCode).toMatchObject({ ok: false, code: 'TOOL_FAILED', tool: 'vizpex.demo.fails_without_code', message: expect.stringContaining('reported a failure') });
    const thrown = await gateway.invokeTool({ tool: 'vizpex.demo.throws_raw' });
    expect(thrown).toMatchObject({ ok: false, code: 'TOOL_EXECUTION_FAILED', tool: 'vizpex.demo.throws_raw' });
    expect(thrown.message).toContain('raw boom');
    const valid = await gateway.invokeTool({ tool: 'vizpex.demo.void_result' });
    expect(valid).toMatchObject({ ok: true, received: 7, tool: 'vizpex.demo.void_result' });
    // ToolRegistry rejects names outside vizpex.<domain>.<action>; gateway search still reflects the custom registry.
    const listing = gateway.searchTools({ query: 'returns_null' });
    expect(listing.tools.map((t) => t.name)).toContain('vizpex.demo.returns_null');
    expect(listing.total).toBe(1);
  });
});

describe('VizpexGateway — capability profiles', () => {
  it('denies admin tools on the default editor profile and exposes admin tools only when unlocked', async () => {
    const { gateway } = await testGateway();
    const denied = await gateway.invokeTool({ tool: 'vizpex.checkpoint.undo', arguments: { expected_revision: 1 } });
    expect(denied).toMatchObject({
      ok: false,
      code: 'CAPABILITY_DENIED',
      tool: 'vizpex.checkpoint.undo',
      details: { tool: 'vizpex.checkpoint.undo', required_profile: 'admin', active_profile: 'editor', allow_admin: false },
    });
    expect(denied.message).toContain('VIZPEX_ALLOW_ADMIN=1');

    const reset = await gateway.invokeTool({ tool: 'vizpex.admin.factory_reset', arguments: { expected_revision: 1 } });
    expect(reset).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED' });
    expect(gateway.effectiveProfile()).toBe('editor');
    expect(gateway.effectiveProfile('admin')).toBe('editor');
    expect(gateway.effectiveProfile('readonly')).toBe('readonly');

    // Editor gateway cannot widen via a per-call profile.
    const widen = await gateway.invokeTool({ tool: 'vizpex.sequence.delete', arguments: { sequence_id: 'seq_x', expected_revision: 1 }, profile: 'admin' });
    expect(widen).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED' });

    // Admin domain is hidden from listing/search on the editor profile.
    expect(gateway.domainListing().some((d) => d.domain === 'admin')).toBe(false);
    expect(gateway.searchTools({ domain: 'admin' }).total).toBe(0);

    const admin = await testGateway({ profile: 'admin', env: { VIZPEX_ALLOW_ADMIN: '1' } });
    expect(admin.gateway.effectiveProfile()).toBe('admin');
    expect(admin.gateway.effectiveProfile('admin')).toBe('admin');
    expect(admin.gateway.effectiveProfile('editor')).toBe('editor');
    expect(admin.gateway.domainListing().some((d) => d.domain === 'admin')).toBe(true);

    // On an admin server, undo works with a revision guard and returns readback.
    const edited = await admin.gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Undo me', start_sec: 0, end_sec: 1, expected_revision: 1 } });
    expect(edited).toMatchObject({ ok: true, revision: 2 });
    const undo = await admin.gateway.invokeTool({ tool: 'vizpex.checkpoint.undo', arguments: { expected_revision: 2 } });
    expect(undo).toMatchObject({ ok: true, revision: 3, post_edit_readback: { verified: true, revision: 3, active_sequence_clip_count: 0 } });
    const redo = await admin.gateway.invokeTool({ tool: 'vizpex.checkpoint.redo', arguments: { expected_revision: 3 } });
    expect(redo).toMatchObject({ ok: true, revision: 4, post_edit_readback: { active_sequence_clip_count: 1 } });

    // Narrowing to editor hides admin tools again.
    const narrowed = await admin.gateway.invokeTool({ tool: 'vizpex.checkpoint.undo', arguments: { expected_revision: 4 }, profile: 'editor' });
    expect(narrowed).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED', details: { active_profile: 'editor', required_profile: 'admin' } });
  });

  it('scopes search results and invocations to the readonly profile', async () => {
    const { gateway } = await testGateway({ profile: 'readonly' });
    expect(gateway.effectiveProfile()).toBe('readonly');
    expect(gateway.effectiveProfile('editor')).toBe('readonly');
    expect(gateway.effectiveProfile('admin')).toBe('readonly');

    const search = gateway.searchTools({ query: 'preset', limit: 100 });
    expect(search.tools.length).toBeGreaterThan(0);
    expect(search.tools.every((t) => t.profile === 'readonly')).toBe(true);
    expect(search.tools.some((t) => t.domain === 'presets')).toBe(true);
    // Editor-only tools are not discoverable on a readonly server.
    const xfade = gateway.searchTools({ query: 'xfade', limit: 100 });
    expect(xfade.total).toBe(0);
    expect(xfade.tools).toEqual([]);
    expect(xfade.hint).toContain('No tools matched');
    // Domain filters are scoped too: only the readonly transition tool is visible in that domain.
    const transitionDomain = gateway.searchTools({ domain: 'transition', limit: 100 });
    expect(transitionDomain.tools.map((t) => t.name)).toEqual(['vizpex.transition.get', 'vizpex.transition.list', 'vizpex.transition.transition_at']);
    expect(transitionDomain.tools.every((t) => t.profile === 'readonly')).toBe(true);
    // A per-call profile cannot widen the scope either.
    expect(gateway.searchTools({ query: 'xfade', profile: 'editor', limit: 100 }).total).toBe(0);

    const all = gateway.searchTools({ limit: 100 });
    expect(all.total).toBe(71);
    expect(all.tools.every((t) => t.profile === 'readonly')).toBe(true);
    // Only domains that contain readonly tools are listed (16 of 18).
    const listing = gateway.domainListing();
    expect(listing).toHaveLength(16);
    expect(listing.every((d) => d.count > 0)).toBe(true);
    expect(listing.map((d) => d.domain)).not.toContain('admin');
    expect(listing.map((d) => d.domain)).not.toContain('sequence');
    expect(listing.find((d) => d.domain === 'presets')?.count).toBe(15);
    const totals = listing.reduce((sum, d) => sum + d.count, 0);
    expect(totals).toBe(71);

    const denied = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Nope', expected_revision: 1 } });
    expect(denied).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED', details: { required_profile: 'editor', active_profile: 'readonly' } });
    // A caller cannot widen beyond the server profile.
    const widen = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Nope', expected_revision: 1 }, profile: 'editor' });
    expect(widen).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED', details: { required_profile: 'editor', active_profile: 'readonly' } });

    const readonly = await gateway.invokeTool({ tool: 'vizpex.project.get_revision' });
    expect(readonly).toMatchObject({ ok: true, revision: 1 });
  });
});

describe('VizpexGateway — uncertain outcomes and recovery', () => {
  it('blocks project mutations after an uncertain outcome until the token is acknowledged', async () => {
    const flaky = new FlakyAdapter();
    const { gateway, dir } = await testGateway({ adapter: flaky });

    flaky.armUncertain(true);
    const uncertain = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Maybe', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    expect(uncertain).toMatchObject({
      ok: false,
      code: 'HOST_RECOVERY_REQUIRED',
      tool: 'vizpex.clip.add',
      details: {
        uncertain: true,
        last_known_revision: 1,
        expected_revision: 1,
        reason: 'uncertain_outcome',
        tool: 'vizpex.clip.add',
      },
    });
    const token = (uncertain.details as any).token as string;
    expect(token).toMatch(/^rcv_[0-9a-f]{36}$/);
    const operationId = (uncertain.details as any).operation_id as string;
    expect(operationId).toMatch(/^op_[0-9a-f]{16}$/);
    expect((uncertain.details as any).next).toContain(token);
    expect(flaky.applyCalls).toBe(1);

    // Snapshot shows the block and token hints only (never the raw token).
    const snapshot = await gateway.getStateSnapshot();
    expect(snapshot).toMatchObject({ recovery: { blocked: true, pending_count: 1 } });
    const hints = (snapshot as any).recovery.pending_hints as string[];
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain('vizpex.clip.add');
    expect(hints.join(' ')).not.toContain(token);

    // Recovery status tool exposes the pending record and token for acknowledgement.
    const status = await gateway.invokeTool({ tool: 'vizpex.recovery.status' });
    expect(status).toMatchObject({ ok: true, blocked: true, pending_count: 1, current_revision: 1 });
    expect((status.pending as any[])[0]).toMatchObject({ token, operation_id: operationId, tool: 'vizpex.clip.add', reason: 'uncertain_outcome', expected_revision: 1, last_known_revision: 1 });
    expect((status.pending as any[])[0].message).toContain('may or may not have modified');
    expect(status.instruction).toContain('vizpex.recovery.acknowledge');

    // Every project mutation is blocked, and blocked attempts do not create extra records.
    const blocked = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Blocked', expected_revision: 1 } });
    expect(blocked).toMatchObject({ ok: false, code: 'HOST_RECOVERY_REQUIRED', tool: 'vizpex.sequence.create' });
    expect(blocked.details).toMatchObject({ blocked: true, pending_count: 1, first_operation_id: operationId });
    expect((blocked.details as any).pending[0]).toMatchObject({ token_hint: expect.stringContaining('rcv_'), operation_id: operationId, tool: 'vizpex.clip.add' });
    expect(JSON.stringify(blocked.details)).not.toContain(token);
    expect((blocked.details as any).next).toContain('vizpex.recovery.acknowledge');
    expect(flaky.applyCalls).toBe(1);

    // Read-only tools remain available while blocked.
    expect(await gateway.invokeTool({ tool: 'vizpex.project.get_revision' })).toMatchObject({ ok: true, revision: 1 });

    // The recovery ledger is persisted with owner-only permissions.
    const ledgerPath = join(dir, 'state', 'recovery.json');
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
    expect(ledger.pending).toHaveLength(1);
    expect(ledger.pending[0].token).toBe(token);
    if (process.platform !== 'win32') {
      expect((await stat(ledgerPath)).mode & 0o777).toBe(0o600);
    }

    // Bad tokens are rejected with RECOVERY_TOKEN_INVALID.
    const badToken = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token: 'rcv_doesnotexist' } });
    expect(badToken).toMatchObject({ ok: false, code: 'RECOVERY_TOKEN_INVALID' });
    expect(await gateway.invokeTool({ tool: 'vizpex.recovery.status' })).toMatchObject({ pending_count: 1, blocked: true });

    // Acknowledge with the real token.
    const ack = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token, note: 'Verified timeline is unchanged' } });
    expect(ack).toMatchObject({
      ok: true,
      acknowledged: true,
      operation_id: operationId,
      note: 'Verified timeline is unchanged',
      remaining_pending: 0,
      blocked: false,
      current_revision: 1,
    });
    expect(ack.post_edit_readback).toBeUndefined();

    // Tokens are single-use.
    const reuse = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token } });
    expect(reuse).toMatchObject({ ok: false, code: 'RECOVERY_TOKEN_INVALID' });
    expect(reuse.message).toContain('already consumed');

    // After acknowledgement, mutations flow again.
    expect(await gateway.getStateSnapshot()).toMatchObject({ recovery: { blocked: false, pending_count: 0, pending_hints: [] } });
    const after = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'After recovery', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    expect(after).toMatchObject({ ok: true, revision: 2, post_edit_readback: { verified: true, revision: 2, active_sequence_clip_count: 1 } });

    // The acknowledgement is recorded in the ledger's recent history.
    const finalStatus = await gateway.invokeTool({ tool: 'vizpex.recovery.status' });
    expect(finalStatus).toMatchObject({ ok: true, blocked: false, pending_count: 0 });
    const recent = finalStatus.recent as any[];
    expect(recent[0]).toMatchObject({ operation_id: operationId, phase: 'acknowledged', acknowledgement_note: 'Verified timeline is unchanged' });
    // The status manager view never exposes raw tokens, including in recent history? Only pending tokens are omitted by the manager.
    expect(finalStatus.current_revision).toBe(2);
  });

  it('handles an uncertain outcome that actually committed the edit', async () => {
    const flaky = new FlakyAdapter();
    const { gateway } = await testGateway({ adapter: flaky });
    flaky.armUncertain(false);
    const uncertain = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Committed', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    expect(uncertain).toMatchObject({ ok: false, code: 'HOST_RECOVERY_REQUIRED', details: { uncertain: true, last_known_revision: 2, expected_revision: 1 } });
    // The edit really landed: operators must reconcile manually before acknowledging.
    const graph = await flaky.getProjectGraph();
    expect(graph.revision).toBe(2);
    expect(graph.sequences[0]!.tracks.flatMap((t) => t.clips)).toHaveLength(1);
    const token = (uncertain.details as any).token as string;
    const ack = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token } });
    expect(ack).toMatchObject({ ok: true, remaining_pending: 0, current_revision: 2 });
    // An exact retry (same deterministic idempotency key) replays the already-applied result instead of duplicating the clip.
    const retrySame = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Committed', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    expect(retrySame).toMatchObject({ ok: true, revision: 2, replayed: true, post_edit_readback: { verified: true, revision: 2, active_sequence_clip_count: 1 } });
    expect((await flaky.getProjectGraph()).sequences[0]!.tracks.flatMap((t) => t.clips)).toHaveLength(1);

    // A different edit based on the stale revision is rejected.
    const retryDifferent = await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Second clip', start_sec: 2, end_sec: 4, expected_revision: 1 } });
    expect(retryDifferent).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', details: { expected_revision: 1, actual_revision: 2 } });
    expect((await flaky.getProjectGraph()).sequences[0]!.tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });

  it('tracks multiple pending recoveries and reports remaining records on acknowledgement', async () => {
    const { gateway } = await testGateway();
    const first = await gateway.recovery.record({ tool: 'vizpex.clip.add', reason: 'uncertain_outcome', message: 'first uncertain outcome' });
    const second = await gateway.recovery.record({ tool: 'vizpex.sequence.create', reason: 'uncertain_outcome', message: 'second uncertain outcome' });
    expect(await gateway.recovery.status()).toMatchObject({ blocked: true, pending_count: 2 });

    const ack1 = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token: first.token } });
    expect(ack1).toMatchObject({ ok: true, remaining_pending: 1, blocked: true, operation_id: first.operation_id });
    expect(ack1.instruction).toContain('More recovery records are pending');
    const stillBlocked = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Blocked', expected_revision: 1 } });
    expect(stillBlocked).toMatchObject({ ok: false, code: 'HOST_RECOVERY_REQUIRED', details: { pending_count: 1, first_operation_id: second.operation_id } });

    const ack2 = await gateway.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token: second.token } });
    expect(ack2).toMatchObject({ ok: true, remaining_pending: 0, blocked: false });
    const allowed = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Allowed', expected_revision: 1 } });
    expect(allowed).toMatchObject({ ok: true, revision: 2 });
  });

  it('reloads pending recovery records from disk in a fresh manager and gateway', async () => {
    const dir = await makeTempDir('vizpex-recovery-');
    tempDirs.push(dir);
    const filePath = join(dir, 'state', 'recovery.json');
    const managerA = new RecoveryManager({ filePath });
    const adapter = new LocalEditorAdapter();
    const config = testConfig(dir);
    const gatewayA = createGateway(config, { adapter, recovery: managerA });
    const recorded = await managerA.record({ tool: 'vizpex.clip.add', reason: 'uncertain_outcome', message: 'persisted uncertain outcome' });
    expect((await gatewayA.getStateSnapshot()).recovery).toMatchObject({ blocked: true, pending_count: 1 });

    // A new process (fresh manager + gateway) still blocks mutations and accepts the persisted token.
    const managerB = new RecoveryManager({ filePath });
    const gatewayB = createGateway(config, { adapter: new LocalEditorAdapter(), recovery: managerB });
    const blocked = await gatewayB.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Blocked', expected_revision: 1 } });
    expect(blocked).toMatchObject({ ok: false, code: 'HOST_RECOVERY_REQUIRED', details: { pending_count: 1 } });
    const ack = await gatewayB.invokeTool({ tool: 'vizpex.recovery.acknowledge', arguments: { token: recorded.token, note: 'reconciled after restart' } });
    expect(ack).toMatchObject({ ok: true, remaining_pending: 0, blocked: false });
    expect(await managerA.status()).toMatchObject({ blocked: true, pending_count: 1 });
  });

  it('reports HostRecoveryRequiredError thrown by tools as already recorded', async () => {
    const record = {
      token: 'rcv_' + 'a'.repeat(36),
      operation_id: 'op_' + 'b'.repeat(16),
      tool: 'vizpex.demo.host_uncertain',
      phase: 'awaiting_ack' as const,
      created_at: new Date().toISOString(),
      reason: 'host_dialog',
      message: 'Host has a modal dialog that could not be dismissed.',
    };
    const registry = new ToolRegistry();
    registry.register(
      tool('vizpex.demo.host_uncertain', {
        title: 'Throws HostRecoveryRequiredError',
        summary: 'Simulates a tool that already recorded a recovery.',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        handler: async () => {
          throw new HostRecoveryRequiredError(record);
        },
      }),
    );
    const { gateway } = await testGateway({ registry });
    const result = await gateway.invokeTool({ tool: 'vizpex.demo.host_uncertain' });
    expect(result).toMatchObject({
      ok: false,
      code: 'HOST_RECOVERY_REQUIRED',
      tool: 'vizpex.demo.host_uncertain',
      details: { token: record.token, operation_id: record.operation_id, already_recorded: true, reason: 'host_dialog' },
    });
    expect(typeof result.duration_ms).toBe('number');
    // The gateway did not record a duplicate entry.
    expect(await gateway.recovery.status()).toMatchObject({ blocked: false, pending_count: 0 });
  });

  it('keeps working through the default file-backed store', async () => {
    const { gateway, dir } = await testGateway();
    const created = await gateway.invokeTool({ tool: 'vizpex.sequence.create', arguments: { name: 'Persisted', expected_revision: 1 } });
    expect(created).toMatchObject({ ok: true, revision: 2 });
    const stored = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
    expect(stored.graph.revision).toBe(2);
    expect(stored.graph.sequences.map((s: any) => s.name)).toEqual(['Sequence 01', 'Persisted']);

    const verify = await gateway.verifyConnection();
    expect(verify.ok).toBe(false);
    expect(verify.ready).toBe(false);
    expect(verify.editor.simulated).toBe(true);
    expect(verify.warnings.join(' ')).toContain('not a connection to Premiere Pro');
    expect(verify.server).toMatchObject({ name: '@vizpex/mcp-server', profile: 'editor', adapter: 'local' });
    expect(verify.editor).toMatchObject({ connected: false, simulated: true, backend: `local-file:${join(dir, 'project.json')}`, revision: 2 });
    expect(verify.always_on_tools).toBeUndefined();
    expect(Array.isArray(verify.warnings)).toBe(true);
    expect(verify.recovery).toEqual({ blocked: false, pending_count: 0 });
    expect(gateway.describe()).toMatchObject({ ok: true, profile: 'editor', adapter: 'local', registry: { total: 855, searchable: 855 } });

    // A second gateway over the same store sees the persisted project.
    const second = createGateway(testConfig(dir));
    expect(await second.getStateSnapshot()).toMatchObject({ project: { revision: 2, name: 'Untitled Vizpex Project' } });
  });
});

describe('MCP server over in-memory transport', () => {
  async function connectClient(gateway: VizpexGateway): Promise<{ client: Client; server: ReturnType<typeof createVizpexServer> }> {
    const server = createVizpexServer(gateway);
    const client = new Client({ name: 'vizpex-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    return { client, server };
  }

  function parseResult(result: any): any {
    const text = result.content?.[0]?.text;
    return JSON.parse(text);
  }

  it('exposes exactly five tools, 13 resources, 4 templates and 14 prompts', async () => {
    const { gateway } = await testGateway();
    const { client } = await connectClient(gateway);

    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(5);
    expect(tools.tools.map((t) => t.name)).toEqual([
      'vizpex.verify_connection',
      'vizpex.get_state_snapshot',
      'vizpex.audit_timeline',
      'vizpex.search_tools',
      'vizpex.invoke_tool',
    ]);
    const invoke = tools.tools.find((t) => t.name === 'vizpex.invoke_tool')!;
    expect(invoke.inputSchema.required).toEqual(['tool']);
    expect(Object.keys(invoke.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['tool', 'arguments', 'idempotency_key', 'profile', 'client']));
    const snapshotTool = tools.tools.find((t) => t.name === 'vizpex.get_state_snapshot')!;
    expect(Object.keys(snapshotTool.inputSchema.properties ?? {})).toEqual(['include_graph', 'include_audit']);
    for (const t of tools.tools) {
      expect(t.description?.length ?? 0).toBeGreaterThan(40);
    }

    const resources = await client.listResources();
    expect(resources.resources).toHaveLength(13);
    expect(resources.resources.map((r) => r.uri)).toContain('vizpex://server/info');
    expect(resources.resources.every((r) => r.mimeType === 'application/json')).toBe(true);
    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map((r) => r.uriTemplate)).toEqual([
      'vizpex://tool/{name}',
      'vizpex://presets/{presetId}',
      'vizpex://assets/entry/{id}',
      'vizpex://workflows/refclone/{sessionId}',
    ]);

    const prompts = await client.listPrompts();
    expect(prompts.prompts).toHaveLength(14);
    expect(prompts.prompts.map((p) => p.name)).toContain('reference-clone-master');
    const refPrompt = prompts.prompts.find((p) => p.name === 'reference-clone-master')!;
    expect(refPrompt.arguments?.map((a) => a.name)).toEqual(['reference_path', 'goal', 'preset', 'output_video_path']);
    expect(refPrompt.arguments?.find((a) => a.name === 'reference_path')?.required).toBe(true);
    expect(refPrompt.arguments?.find((a) => a.name === 'goal')?.required).not.toBe(true);
  });

  it('calls all five always-on tools with structured content and isError flags', async () => {
    const { gateway } = await testGateway();
    const { client } = await connectClient(gateway);

    const verify = await client.callTool({ name: 'vizpex.verify_connection', arguments: {} });
    expect(verify.isError).toBe(true);
    const verifyPayload = parseResult(verify);
    expect((verify.structuredContent as any)?.ok).toBe(false);
    expect(verifyPayload).toMatchObject({ ok: false, ready: false, server: { name: '@vizpex/mcp-server', profile: 'editor' }, editor: { connected: false, simulated: true, revision: 1 }, recovery: { blocked: false, pending_count: 0 } });

    const snapshot = await client.callTool({ name: 'vizpex.get_state_snapshot', arguments: {} });
    const snapshotPayload = parseResult(snapshot);
    expect(snapshot.isError).toBeUndefined();
    expect(snapshotPayload).toMatchObject({ ok: true, project: { revision: 1 }, capability_profile: 'editor', default_preset: 'social.reels_tiktok_shorts', registry: { total: 855, searchable: 855, domains: 18 } });
    expect(snapshotPayload.graph).toBeUndefined();
    expect(snapshotPayload.audit).toBeUndefined();

    const snapshotWithExtras = parseResult(await client.callTool({ name: 'vizpex.get_state_snapshot', arguments: { include_graph: true, include_audit: true } }));
    expect(snapshotWithExtras.graph.sequences).toHaveLength(1);
    expect(snapshotWithExtras.audit).toMatchObject({ ok: true, preset_id: 'social.reels_tiktok_shorts' });

    const audit = parseResult(await client.callTool({ name: 'vizpex.audit_timeline', arguments: {} }));
    expect(audit).toMatchObject({ ok: true, preset_id: 'social.reels_tiktok_shorts', errors: 0, warnings: 1, issues: [{ severity: 'warning', code: 'sequence.empty' }] });
    expect(audit.checked).toMatchObject({ sequences: 1, tracks: 3, clips: 0 });

    const unknownPresetAudit = parseResult(await client.callTool({ name: 'vizpex.audit_timeline', arguments: { preset: 'vimeo' } }));
    expect(unknownPresetAudit.ok).toBe(false);
    expect(unknownPresetAudit.errors).toBeGreaterThan(0);
    expect(unknownPresetAudit.issues.some((i: any) => i.code === 'audit.unknown_preset')).toBe(true);

    const search = parseResult(await client.callTool({ name: 'vizpex.search_tools', arguments: { query: 'xfade', limit: 10 } }));
    expect(search).toMatchObject({ ok: true, query: 'xfade', returned: 10, profile: 'editor' });
    expect(search.total).toBeGreaterThan(50);
    expect(search.tools[0]).toHaveProperty('name');
    expect(search.tools[0].input_schema).toBeUndefined();
    expect(search.domain_directory).toBeUndefined();

    const schemaSearch = parseResult(await client.callTool({ name: 'vizpex.search_tools', arguments: { query: 'vizpex.captions.lint', include_schema: true, limit: 1 } }));
    expect(schemaSearch.tools[0]).toMatchObject({ name: 'vizpex.captions.lint', required_args: ['preset'] });
    expect(schemaSearch.tools[0].input_schema.properties.preset).toBeDefined();

    // Browsing with no query returns the domain directory (17 domains on the editor profile; admin is hidden).
    const browse = parseResult(await client.callTool({ name: 'vizpex.search_tools', arguments: {} }));
    expect(browse.ok).toBe(true);
    expect(browse.profile).toBe('editor');
    expect(browse.domain_directory).toHaveLength(17);
    expect(browse.domain_directory.map((d: any) => d.domain)).not.toContain('admin');
    expect(browse.tools.length).toBe(20);

    const filtered = parseResult(await client.callTool({ name: 'vizpex.search_tools', arguments: { domain: 'presets', side_effect: 'none', limit: 5 } }));
    expect(filtered.total).toBeGreaterThan(5);
    expect(filtered.tools).toHaveLength(5);
    expect(filtered.tools.every((t: any) => t.domain === 'presets' && t.side_effect === 'none')).toBe(true);

    // Out-of-range limit is rejected by the MCP tool's own Zod schema.
    const badLimit = await client.callTool({ name: 'vizpex.search_tools', arguments: { query: 'clip', limit: 500 } });
    expect(badLimit.isError).toBe(true);

    const deny = await client.callTool({ name: 'vizpex.invoke_tool', arguments: { tool: 'vizpex.sequence.create', arguments: { name: 'No revision' } } });
    expect(deny.isError).toBe(true);
    expect(parseResult(deny)).toMatchObject({ ok: false, code: 'EXPECTED_REVISION_REQUIRED', details: { current_revision: 1 } });

    const created = await client.callTool({
      name: 'vizpex.invoke_tool',
      arguments: { tool: 'vizpex.sequence.create', arguments: { name: 'MCP sequence', expected_revision: 1 } },
    });
    expect(created.isError).toBeUndefined();
    const createdPayload = parseResult(created);
    expect(createdPayload).toMatchObject({ ok: true, tool: 'vizpex.sequence.create', revision: 2, post_edit_readback: { verified: true, revision: 2, active_sequence_track_count: 3 } });
    expect((created.structuredContent as any).revision).toBe(2);

    const clip = parseResult(
      await client.callTool({
        name: 'vizpex.invoke_tool',
        arguments: {
          tool: 'vizpex.clip.add',
          arguments: { name: 'MCP clip', start_sec: 0, end_sec: 2.5, expected_revision: 2 },
          idempotency_key: 'mcp-clip-1',
          client: 'vitest',
        },
      }),
    );
    expect(clip).toMatchObject({ ok: true, revision: 3, post_edit_readback: { verified: true, revision: 3, active_sequence_clip_count: 1, active_sequence_duration_sec: 2.5 } });

    const adminDenied = await client.callTool({ name: 'vizpex.invoke_tool', arguments: { tool: 'vizpex.admin.factory_reset', arguments: { expected_revision: 3 } } });
    expect(adminDenied.isError).toBe(true);
    expect(parseResult(adminDenied)).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED' });

    const refreshed = parseResult(await client.callTool({ name: 'vizpex.get_state_snapshot', arguments: { include_audit: true } }));
    expect(refreshed.project.revision).toBe(3);
    expect(refreshed.active_sequence.clip_count).toBe(1);
    expect(refreshed.audit).toMatchObject({ ok: true, revision: 3, errors: 0 });
  });

  it('serves static resources, templates and guided prompts', async () => {
    const { gateway, adapter } = await testGateway();
    const seqId = (await adapter.getProjectGraph()).sequences[0]!.id;
    const { client } = await connectClient(gateway);

    const readJson = async (uri: string) => {
      const result = (await client.readResource({ uri })) as any;
      expect(result.contents).toHaveLength(1);
      expect(result.contents[0].mimeType).toBe('application/json');
      return JSON.parse(result.contents[0].text);
    };

    const serverInfo = await readJson('vizpex://server/info');
    expect(serverInfo).toMatchObject({ ok: true, name: '@vizpex/mcp-server', active_profile: 'editor', allow_admin: false, default_preset: 'social.reels_tiktok_shorts' });
    expect(serverInfo.always_on_tools).toHaveLength(5);
    const capabilities = await readJson('vizpex://server/capabilities');
    expect(capabilities.registry).toMatchObject({ total_tools: 855, searchable_domain_tools: 855, by_profile: { readonly: 71, editor: 773, admin: 11 } });
    expect(capabilities.registry.domains).toHaveLength(18);
    expect(await readJson('vizpex://safety/rules')).toMatchObject({ ok: true, revision_guard: { missing_revision: expect.stringContaining('EXPECTED_REVISION_REQUIRED') }, profiles: { admin: expect.stringContaining('VIZPEX_ALLOW_ADMIN=1') } });
    expect(await readJson('vizpex://project/state')).toMatchObject({ ok: true, project: { revision: 1, id: expect.stringMatching(/^prj_/) } });
    expect((await readJson('vizpex://project/graph')).graph.sequences).toHaveLength(1);
    const presets = await readJson('vizpex://presets');
    expect(presets.count).toBe(6);
    expect(presets.presets).toHaveLength(6);
    expect(presets.presets[0]).toMatchObject({ id: 'social.reels_tiktok_shorts', safe_rect_normalized: { x: 0, y: 0.14, width: 0.85, height: 0.64 } });
    const styleDefaults = await readJson('vizpex://captions/style-defaults');
    expect(styleDefaults).toMatchObject({ ok: true, default_style: { font_size_px: 72, words_per_page: 3, uppercase: true }, style_presets: { reels_kinetic: { values: { font_size_px: 84, words_per_page: 2 } } } });
    expect(styleDefaults.style_keys).toContain('active_word_color');
    expect(Object.keys(styleDefaults.style_presets)).toEqual(['reels_kinetic', 'tiktok_pop', 'youtube_clean', 'netflix_box', 'bbc_box', 'dcmp_accessible', 'podcast_minimal']);
    const layout = await readJson('vizpex://assets/layout');
    expect(layout.leaf_folder_count).toBe(30);
    expect(layout.leaf_folders).toHaveLength(30);
    const catalog = await readJson('vizpex://assets/catalog');
    expect(catalog.catalog_entry_count).toBe(97);
    expect(catalog.entries).toHaveLength(97);
    const domains = await readJson('vizpex://registry/domains');
    expect(domains.total).toBe(855);
    expect(domains.domains).toHaveLength(18);
    expect(await readJson('vizpex://workflows/reference-clone-master')).toMatchObject({ ok: true, workflow_id: 'reference-clone-master', version: 2, mandatory: true, phases: [{ phase: 'A' }, { phase: 'B' }, { phase: 'C' }] });
    const remotion = await readJson('vizpex://remotion/compositions');
    expect(remotion.compositions.length).toBeGreaterThanOrEqual(4);
    expect(remotion.components.map((c: any) => c.name)).toEqual(['SpringCameraRig', 'KineticCaptions', 'LayeredSubjectScene', 'HookAndCTACard']);
    expect(await readJson('vizpex://integrations/editor-bridge')).toMatchObject({ ok: true });

    // Resource templates
    const toolDetail = await readJson('vizpex://tool/vizpex.clip.add');
    expect(toolDetail).toMatchObject({ ok: true, name: 'vizpex.clip.add', domain: 'clip', profile: 'editor', side_effect: 'project' });
    expect(toolDetail.input_schema.required).toEqual(expect.arrayContaining(['name', 'start_sec', 'end_sec', 'expected_revision']));
    expect((await readJson('vizpex://tool/clip.add')).name).toBe('vizpex.clip.add');
    expect(await readJson('vizpex://tool/vizpex.nope.missing')).toMatchObject({ ok: false, code: 'TOOL_NOT_FOUND' });

    const presetDetail = await readJson('vizpex://presets/reels');
    expect(presetDetail).toMatchObject({ ok: true, preset: { id: 'social.reels_tiktok_shorts' }, safe_rect_normalized: { x: 0, y: 0.14, width: 0.85, height: 0.64 } });
    expect(await readJson('vizpex://presets/vimeo')).toMatchObject({ ok: false, code: 'UNKNOWN_PRESET' });

    const catalogEntry = catalog.entries[0];
    const entry = await readJson(`vizpex://assets/entry/${encodeURIComponent(catalogEntry.id)}`);
    expect(entry).toMatchObject({ ok: true });
    expect(await readJson('vizpex://assets/entry/does-not-exist-xyz')).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    expect(await readJson('vizpex://workflows/refclone/nope')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });

    // Prompt rendering
    const prompt = await client.getPrompt({ name: 'reference-clone-master', arguments: { reference_path: '/videos/ref.mp4', goal: 'Launch a product', preset: 'reels' } });
    expect(prompt.description).toBe('reference-clone-master v2 workflow');
    expect(prompt.messages).toHaveLength(1);
    expect(prompt.messages[0]!.role).toBe('user');
    const text = (prompt.messages[0]!.content as any).text as string;
    expect(text).toContain('/videos/ref.mp4');
    expect(text).toContain('Launch a product');
    expect(text).toContain('vizpex.workflows.refclone.start');
    expect(text).toContain('vizpex.workflows.refclone.diff_pass');
    expect(text).toContain('visual_diff.jpg');
    expect(text).toContain('PHASE C');

    const reelsPrompt = await client.getPrompt({ name: 'reels-short-from-brief', arguments: { brief: 'Promote a coffee subscription' } });
    const reelsText = (reelsPrompt.messages[0]!.content as any).text as string;
    expect(reelsText).toContain('Promote a coffee subscription');
    expect(reelsText).toContain('social.reels_tiktok_shorts');
    expect(reelsText).toContain('top 14%');

    // Required prompt arguments are validated.
    await expect(client.getPrompt({ name: 'reference-clone-master', arguments: {} })).rejects.toThrow();
    await expect(client.getPrompt({ name: 'no-such-prompt' })).rejects.toThrow();

    // The project state resource reflects edits and recovery hints.
    await gateway.invokeTool({ tool: 'vizpex.clip.add', arguments: { name: 'Resource clip', start_sec: 0, end_sec: 2, expected_revision: 1 } });
    const state = await readJson('vizpex://project/state');
    expect(state.project.revision).toBe(2);
    expect(state.active_sequence.clip_count).toBe(1);
    expect(state.active_sequence.id).toBe(seqId);
  });
});
