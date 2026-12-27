/** Palette, typography and safe-area helpers shared by every Vizpex composition. */

export const FONT_STACK =
  '"Inter", "SF Pro Display", "Helvetica Neue", "Segoe UI", Roboto, Arial, sans-serif';

export const MONO_STACK =
  '"JetBrains Mono", "SF Mono", "Cascadia Code", Menlo, Consolas, monospace';

export const INK = '#0B0C10';
export const PAPER = '#F7F5EF';
export const DEFAULT_PALETTE = ['#FF3D81', '#FFE45C', '#5B8CFF', '#22D3A6', '#0B0C10'];

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

function normalizeHex(hex: string | undefined, fallback: string): string {
  const raw = (hex ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return fallback;
}

export function hexToRgb(hex: string | undefined, fallback = '#FF3D81'): [number, number, number] {
  const value = normalizeHex(hex, fallback);
  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
  ];
}

/** Convert a hex colour to `rgba(r, g, b, alpha)` for translucent overlays. */
export function withAlpha(hex: string | undefined, alpha: number, fallback = '#FF3D81'): string {
  const [r, g, b] = hexToRgb(hex, fallback);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(4)})`;
}

/** Blend two hex colours (t=0 -> a, t=1 -> b). */
export function mixHex(a: string | undefined, b: string | undefined, t: number): string {
  const ca = hexToRgb(a, '#000000');
  const cb = hexToRgb(b, '#FFFFFF');
  const k = clamp(t, 0, 1);
  const channel = (i: number): string =>
    Math.round(lerp(ca[i] ?? 0, cb[i] ?? 0, k))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

/** Relative luminance 0..1 (sRGB approximation) used to pick readable ink colours. */
export function luminance(hex: string | undefined, fallback = '#FF3D81'): number {
  const [r, g, b] = hexToRgb(hex, fallback).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Pick a dark or light text colour with the strongest contrast against `background`. */
export function readableInk(background: string | undefined, fallback = '#FF3D81'): string {
  return luminance(background, fallback) > 0.45 ? '#0B0C10' : '#FFFFFF';
}

export function paletteOrDefault(palette: string[] | undefined, count = 5): string[] {
  const source = Array.isArray(palette) ? palette.filter((c) => typeof c === 'string' && c.trim() !== '') : [];
  const merged = [...source, ...DEFAULT_PALETTE];
  const out: string[] = [];
  for (const colour of merged) {
    const normalized = normalizeHex(colour, '');
    if (normalized && !out.includes(normalized)) out.push(normalized);
    if (out.length >= count) break;
  }
  return out.length > 0 ? out : DEFAULT_PALETTE.slice(0, count);
}

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  portrait: boolean;
}

/**
 * Pixel insets for the active stage.
 *
 * Portrait (Reels / TikTok / Shorts): 14% top, 22% bottom, 15% right kept free
 * of critical text and CTAs (matches the social.reels_tiktok_shorts preset).
 * Landscape/square: conservative 7-10% margins for broadcast/YouTube safety.
 */
export function safeInsets(width: number, height: number): SafeInsets {
  const portrait = height > width * 1.05;
  if (portrait) {
    return {
      top: Math.round(height * 0.14),
      right: Math.round(width * 0.15),
      bottom: Math.round(height * 0.22),
      left: Math.round(width * 0.07),
      portrait: true,
    };
  }
  const square = Math.abs(height - width) <= width * 0.05;
  return {
    top: Math.round(height * (square ? 0.09 : 0.08)),
    right: Math.round(width * 0.07),
    bottom: Math.round(height * (square ? 0.1 : 0.1)),
    left: Math.round(width * 0.07),
    portrait: false,
  };
}

/** Typography scale derived from the stage's short edge so every aspect ratio stays legible. */
export function stageScale(width: number, height: number): number {
  const shortEdge = Math.min(width, height);
  return clamp(shortEdge / 1080, 0.35, 1.6);
}

export function readableWidth(width: number, height: number): number {
  const insets = safeInsets(width, height);
  return Math.max(120, width - insets.left - insets.right);
}
