import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../premiere-panel/sequence-inspection.js', import.meta.url), 'utf8');

describe('Panel sequence inspection', () => {
  it('shows a bounded read-only page without claiming edits are connected', () => {
    const button: any = { disabled: false, addEventListener(_name: string, fn: () => void) { this.click = fn; } };
    const output = { textContent: '' };
    const child: any = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.kill = () => {};
    const modules: Record<string, any> = {
      process: { env: { PATH: '/system' } },
      path: { delimiter: ':' },
      child_process: { spawn(_node: string, args: string[], options: any) {
        expect(args).toEqual(['/sequence-helper']);
        expect(options.shell).toBe(false);
        return child;
      } },
    };
    runInNewContext(source, {
      document: { getElementById: (id: string) => id === 'inspect-sequence' ? button : output },
      window: { VIZPEX_PANEL_CONFIG: { node: '/node', sequenceHelper: '/sequence-helper' } },
      require: (name: string) => modules[name], setTimeout, clearTimeout,
    });
    button.click();
    child.stdout.emit('data', JSON.stringify({
      ok: true, scope: 'premiere-read-only-sequence-page', editing_bridge: false,
      sequence: { name: 'Test', pagination: { returned: 2, truncated: true } },
    }));
    child.emit('close');
    expect(output.textContent).toContain('partial page');
    expect(output.textContent).toContain('editing is not connected');
  });
});
