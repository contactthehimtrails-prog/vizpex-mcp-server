import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../premiere-panel/panel.js', import.meta.url), 'utf8');

function panel(cep?: { evalScript: (script: string, callback: (result: string) => void) => void }) {
  const elements = Object.fromEntries(
    ['check', 'host-status', 'project-status', 'sequence-status', 'detail'].map((id) => [
      id,
      { textContent: '', className: '', disabled: false, click: () => {}, addEventListener(_name: string, callback: () => void) { this.click = callback; } },
    ]),
  );
  runInNewContext(source, { document: { getElementById: (id: string) => elements[id] }, window: { __adobe_cep__: cep } });
  return elements;
}

describe('Premiere panel host check', () => {
  it('declares the intended CEP manifest and visible panel', () => {
    const manifest = readFileSync(new URL('../premiere-panel/CSXS/manifest.xml', import.meta.url), 'utf8');
    expect(manifest).toContain('<ExtensionManifest Version="7.0"');
    expect(manifest).toContain('<RequiredRuntime Name="CSXS" Version="9.0"');
    expect(manifest).toContain('<AutoVisible>true</AutoVisible>');
  });

  it('reports unavailable outside the host, without claiming a bridge connection', () => {
    const ui = panel();
    ui.check.click();
    expect(ui['host-status'].textContent).toBe('Unavailable');
    expect(ui.detail.textContent).toContain('not yet implemented');
  });

  it('accepts only a bounded response from the fixed read-only query', () => {
    let captured = '';
    const ui = panel({ evalScript(script, callback) { captured = script; callback('VIZPEX_STATUS|1|1'); } });
    ui.check.click();
    expect(captured).toContain('app.project');
    expect(captured).not.toContain('save');
    expect(ui['host-status'].textContent).toBe('Connected');
    expect(ui['project-status'].textContent).toBe('Open');
    expect(ui['sequence-status'].textContent).toBe('Open');
    expect(ui.detail.textContent).toContain('not connected yet');
  });

  it('fails closed on invalid host output', () => {
    const ui = panel({ evalScript(_script, callback) { callback('EvalScript error.'); } });
    ui.check.click();
    expect(ui['host-status'].textContent).toBe('Check failed');
    expect(ui['project-status'].textContent).toBe('Unknown');
    expect(ui.check.disabled).toBe(false);
  });
});
