import type { ToolDefinition } from '../types.js';
import { systemTools } from './system.js';
import { projectTools } from './project.js';
import { buildClipPropertyTools } from './clip-properties.js';
import { transitionTools } from './transitions.js';
import { buildAudioTools } from './audio.js';
import { buildCaptionTools } from './captions.js';
import { mediaToolList } from './media.js';
import { assetsToolList } from './assets.js';
import { workflowToolList } from './workflows.js';
import { presetToolList } from './presets.js';
import { adminToolList } from './admin.js';

export { systemTools } from './system.js';
export { projectTools } from './project.js';
export { buildClipPropertyTools } from './clip-properties.js';
export { transitionTools } from './transitions.js';
export { buildAudioTools } from './audio.js';
export { buildCaptionTools } from './captions.js';
export { mediaToolList } from './media.js';
export { assetsToolList } from './assets.js';
export { workflowToolList } from './workflows.js';
export { presetToolList } from './presets.js';
export { adminToolList } from './admin.js';

/**
 * Build every registry tool module. Called once per server instance; the
 * registry rejects duplicates so double registration is impossible.
 */
export function buildAllTools(): ToolDefinition[] {
  return [
    ...systemTools,
    ...projectTools,
    ...buildClipPropertyTools(),
    ...transitionTools,
    ...buildAudioTools(),
    ...buildCaptionTools(),
    ...mediaToolList,
    ...assetsToolList,
    ...workflowToolList,
    ...presetToolList,
    ...adminToolList,
  ];
}
