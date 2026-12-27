import { describe, expect, it, vi } from 'vitest';
import { PremierePreviewSession } from '../src/adapter/premiere-preview-session.js';
import { systemTools } from '../src/registry/tools/system.js';

const ready = { structuredContent: { ok: true, data: {
  schemaVersion: 'premiere-pro-mcp.first-run.v1', overall: 'ready',
  safeCheck: { readOnly: true, mutatesProject: false },
} } };
const plan = { sequence_id: 'seq', operations: [{ type: 'remove_clip' as const, node_id: 'clip' }] };

describe('Persistent Premiere preview session', () => {
  it('reuses one connector session for serialized read-only previews', async () => {
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn(async ({ name }: { name: string }) => name === 'verify_premiere_connection'
        ? ready : { structuredContent: { ok: true, data: { confirmationToken: 'token', applied: false } } }),
    };
    const session = new PremierePreviewSession({ client: client as never, transport: {} as never });
    const [first, second] = await Promise.all([session.preview(plan, '/project.prproj'), session.preview(plan, '/project.prproj')]);
    expect(first).toEqual(second);
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.callTool.mock.calls.map(([call]) => call.name)).toEqual([
      'verify_premiere_connection', 'preview_edit_plan', 'preview_edit_plan',
    ]);
    await session.close();
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('fails closed on an unverified connection and never dispatches a preview', async () => {
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn().mockResolvedValue({ structuredContent: { ok: false } }),
    };
    const session = new PremierePreviewSession({ client: client as never, transport: {} as never });
    await expect(session.preview(plan, '/project.prproj')).rejects.toMatchObject({ code: 'PREMIERE_PREVIEW_FAILED' });
    expect(client.callTool).toHaveBeenCalledTimes(1);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('rejects relative paths and empty plans without starting a connector', async () => {
    const client = { connect: vi.fn(), close: vi.fn(), callTool: vi.fn() };
    const session = new PremierePreviewSession({ client: client as never, transport: {} as never });
    await expect(session.preview(plan, 'project.prproj')).rejects.toMatchObject({ code: 'PREMIERE_PREVIEW_INVALID' });
    await expect(session.preview({ operations: [] }, '/project.prproj')).rejects.toMatchObject({ code: 'PREMIERE_PREVIEW_INVALID' });
    expect(client.connect).not.toHaveBeenCalled();
  });

  it('closes a timed-out session and does not dispatch after a late connection', async () => {
    let finishConnect!: () => void;
    const client = {
      connect: vi.fn(() => new Promise<void>((resolve) => { finishConnect = resolve; })),
      close: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn().mockResolvedValue(ready),
    };
    const session = new PremierePreviewSession({ client: client as never, transport: {} as never, timeoutMs: 10 });
    await expect(session.preview(plan, '/project.prproj')).rejects.toMatchObject({ code: 'PREMIERE_PREVIEW_FAILED' });
    expect(session.isClosed).toBe(true);
    finishConnect();
    await Promise.resolve();
    await Promise.resolve();
    expect(client.callTool).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledTimes(1);
  });
});

describe('Premiere preview gateway tool', () => {
  it('returns a read-only review without exposing a host confirmation token', async () => {
    const preview = vi.fn().mockResolvedValue({ data: { confirmationToken: 'secret-token', applied: false, changes: [] } });
    const tool = systemTools.find((item) => item.name === 'vizpex.system.preview_premiere_edit')!;
    const result = await tool.handler({
      expected_project_path: '/project.prproj', sequence_id: 'seq', operations: plan.operations,
    }, { getPremierePreviewSession: () => ({ preview }) } as never);
    expect(result).toMatchObject({ ok: true, applied: false, can_apply: false });
    expect(JSON.stringify(result)).not.toContain('secret-token');
  });
});
