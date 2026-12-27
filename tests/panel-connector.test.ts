import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../premiere-panel/connector.js', import.meta.url), 'utf8');

describe('Premiere panel connector check', () => {
  it('shows a verified read-only check without claiming editing is connected', () => {
    const elements: Record<string, any> = {};
    for (const id of ['check-connector', 'connector-status', 'detail']) {
      elements[id] = { textContent: '', className: '', disabled: false, addEventListener(_name: string, fn: () => void) { this.click = fn; } };
    }
    const child = new EventEmitter() as any;
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.kill = () => {};
    let options: any;
    const modules: Record<string, unknown> = {
      process: { env: { PATH: '/system' } },
      path: { delimiter: ':' },
      child_process: { spawn(_node: string, args: string[], opts: unknown) { expect(args).toEqual(['/status-helper']); options = opts; return child; } },
    };
    runInNewContext(source, {
      document: { getElementById: (id: string) => elements[id] },
      window: { VIZPEX_PANEL_CONFIG: { node: '/node', statusHelper: '/status-helper', connectorDirectory: '/connector' } },
      require: (name: string) => modules[name],
      setTimeout, clearTimeout,
    });
    elements['check-connector'].click();
    expect(options.shell).toBe(false);
    expect(options.env.PATH).toBe('/connector:/system');
    child.stdout.emit('data', JSON.stringify({ ok: true, scope: 'read-only-first-run', editing_bridge: false }));
    child.emit('close');
    expect(elements['connector-status'].textContent).toBe('Verified (read-only)');
    expect(elements.detail.textContent).toContain('Vizpex editing is not connected');
  });
});
