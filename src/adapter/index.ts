import type { VizpexConfig } from '../config.js';
import { LocalEditorAdapter } from './local-adapter.js';
import { HttpEditorAdapter } from './http-adapter.js';
import type { EditorAdapter } from './types.js';

export * from './types.js';
export * from './errors.js';
export * from './factory.js';
export { LocalEditorAdapter, type LocalEditorAdapterOptions } from './local-adapter.js';
export { HttpEditorAdapter, type HttpEditorAdapterOptions } from './http-adapter.js';

/** Build the adapter selected by configuration. The local store works out of the box. */
export function createEditorAdapter(config: Pick<VizpexConfig, 'adapter' | 'projectStore' | 'bridgeUrl' | 'bridgeToken'>): EditorAdapter {
  if (config.adapter === 'bridge') {
    return new HttpEditorAdapter({ baseUrl: config.bridgeUrl, token: config.bridgeToken });
  }
  return new LocalEditorAdapter({ filePath: config.projectStore });
}
