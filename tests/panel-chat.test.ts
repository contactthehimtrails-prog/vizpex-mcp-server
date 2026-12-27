import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../premiere-panel/chat.js', import.meta.url), 'utf8');

describe('Premiere panel text chat', () => {
  it('sends credentials over stdin, not arguments, and renders reply as text', () => {
    const elements: Record<string, any> = {};
    for (const id of ['ai-provider', 'ai-model', 'ai-key', 'ai-prompt', 'ai-send', 'ai-transcript', 'ai-status', 'ai-progress', 'activity-timeline']) {
      elements[id] = { value: '', textContent: '', disabled: false, children: [], addEventListener(_event: string, fn: () => void) { this.click = fn; }, appendChild(child: unknown) { this.children.push(child); }, removeAttribute() {} };
    }
    elements['ai-provider'].value = 'openai';
    elements['ai-model'].value = 'example-model';
    elements['ai-key'].value = 'secret';
    elements['ai-prompt'].value = 'Hello';
    const child = new EventEmitter() as any;
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = new EventEmitter();
    let payload = '';
    child.stdin.end = (value: string) => { payload = value; };
    let args: string[] = [];
    let spawnOptions: any;
    const requireStub = (name: string) => {
      expect(name).toBe('child_process');
      return { spawn(_node: string, received: string[], options: unknown) { args = received; spawnOptions = options; return child; } };
    };
    const document = {
      getElementById: (id: string) => elements[id],
      createElement: () => ({ textContent: '', children: [] as unknown[], appendChild(item: unknown) { this.children.push(item); } }),
      createTextNode: (value: string) => ({ textContent: value }),
    };
    runInNewContext(source, { document, window: { VIZPEX_PANEL_CONFIG: { node: '/node', helper: '/helper' } }, require: requireStub });
    elements['ai-send'].click();
    expect(args).toEqual(['/helper']);
    expect(JSON.stringify(args)).not.toContain('secret');
    expect(spawnOptions.shell).toBe(false);
    expect(JSON.parse(payload)).toMatchObject({ apiKey: 'secret', provider: 'openai', messages: [{ role: 'user', content: 'Hello' }] });
    child.stdout.emit('data', JSON.stringify({ ok: true, text: '<img onerror=bad>' }));
    child.emit('close', 0);
    expect(elements['ai-transcript'].children[1].children[1].textContent).toBe('<img onerror=bad>');
    expect(elements['ai-status'].textContent).toContain('Premiere editing is not connected');
    expect(elements['ai-progress'].value).toBe(100);
    expect(elements['activity-timeline'].children).toHaveLength(2);
    expect(elements['activity-timeline'].children[1].textContent).toContain('no Premiere edit');
  });
});
