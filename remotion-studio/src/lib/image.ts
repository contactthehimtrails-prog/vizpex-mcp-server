import { staticFile } from 'remotion';

/**
 * Resolve an image reference for use in a Remotion composition.
 * - http(s), data: and blob: URLs are passed through unchanged.
 * - Anything else is treated as a file inside remotion-studio/public/.
 */
export function resolveImageSrc(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return trimmed;
  return staticFile(trimmed.replace(/^\/+/, ''));
}
