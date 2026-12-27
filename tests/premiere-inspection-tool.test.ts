import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/media/process.js', () => ({ runProcess: vi.fn() }));
import { runProcess } from '../src/media/process.js';
import { systemTools } from '../src/registry/tools/system.js';

const inspection = systemTools.find((item) => item.name === 'vizpex.system.inspect_premiere_sequence')!;

describe('Premiere inspection registry tool', () => {
  beforeEach(() => vi.resetAllMocks());

  it('returns a clearly labeled read-only bounded page', async () => {
    vi.mocked(runProcess).mockResolvedValue({
      stdout: JSON.stringify({ ok: true, scope: 'premiere-read-only-sequence-page', editing_bridge: false, sequence: { pagination: { truncated: true } } }),
      stderr: '', exitCode: 0, durationMs: 1,
    });
    const result = await inspection.handler({}, {} as never);
    expect(result).toMatchObject({ ok: true, editing_bridge: false, sequence: { pagination: { truncated: true } } });
  });

  it('rejects failed, malformed and editing-bridge receipts', async () => {
    for (const payload of ['invalid', JSON.stringify({ ok: false }), JSON.stringify({ ok: true, editing_bridge: true })]) {
      vi.mocked(runProcess).mockResolvedValue({ stdout: payload, stderr: '', exitCode: 0, durationMs: 1 });
      await expect(inspection.handler({}, {} as never)).rejects.toMatchObject({ code: 'PREMIERE_INSPECTION_FAILED' });
    }
  });

  it('requires the first page identity to request another page', async () => {
    await expect(inspection.handler({ clip_offset: 50 }, {} as never)).rejects.toMatchObject({ code: 'SEQUENCE_ID_REQUIRED' });
    expect(runProcess).not.toHaveBeenCalled();
    vi.mocked(runProcess).mockResolvedValue({
      stdout: JSON.stringify({ ok: true, scope: 'premiere-read-only-sequence-page', editing_bridge: false, sequence: { pagination: { truncated: false } } }),
      stderr: '', exitCode: 0, durationMs: 1,
    });
    await inspection.handler({ clip_offset: 50, expected_sequence_id: 'seq-id' }, {} as never);
    expect(vi.mocked(runProcess).mock.calls[0]![1]).toEqual(expect.arrayContaining(['--offset', '50', '--sequence-id', 'seq-id']));
  });
});
