import { spring } from 'remotion';
import type { CaptionCue, CaptionPage, CaptionWordTiming } from './types';
import { clamp } from './theme';

/** Springy overshoot used for word pops and badges. */
export function popSpring(frame: number, fps: number, delay = 0): number {
  return spring({
    frame: Math.max(0, frame - delay),
    fps,
    config: { damping: 13, stiffness: 210, mass: 0.8 },
  });
}

/** Smooth, calm spring for cards, titles and panels. */
export function smoothSpring(frame: number, fps: number, delay = 0, durationInFrames?: number): number {
  return spring({
    frame: Math.max(0, frame - delay),
    fps,
    durationInFrames,
    config: { damping: 26, stiffness: 110, mass: 0.9 },
  });
}

/** Snappy spring for camera moves and CTA buttons. */
export function snapSpring(frame: number, fps: number, delay = 0, durationInFrames?: number): number {
  return spring({
    frame: Math.max(0, frame - delay),
    fps,
    durationInFrames,
    config: { damping: 17, stiffness: 190, mass: 0.7 },
  });
}

/** Linear clamped ramp from a to b across [start, end]. */
export function ramp(value: number, start: number, end: number, from = 0, to = 1): number {
  if (end === start) return value >= end ? to : from;
  const t = clamp((value - start) / (end - start), 0, 1);
  return from + (to - from) * t;
}

/** Fade in over `inFrames` at the start and out over `outFrames` at the end. */
export function fadeInOut(frame: number, durationInFrames: number, inFrames = 8, outFrames = 8): number {
  const fadeIn = inFrames <= 0 ? 1 : clamp(frame / inFrames, 0, 1);
  const fadeOut = outFrames <= 0 ? 1 : clamp((durationInFrames - 1 - frame) / outFrames, 0, 1);
  return Math.min(fadeIn, fadeOut);
}

/** Remove surrounding punctuation for display while keeping the spoken punctuation in SRT exports. */
export function cleanWord(raw: string): string {
  return raw.replace(/^[\s"“”„«»(\[{]+|[\s"“”„«»)\]}]+$/g, '');
}

/**
 * Estimate per-word timings inside a cue by character weight.
 * Cue-level transcripts from faster-whisper do not carry word timings, so the
 * kinetic captions distribute the cue duration proportionally to word length.
 */
export function estimateWordTimings(cue: CaptionCue, globalStartIndex = 0): CaptionWordTiming[] {
  const rawWords = cue.text.trim().split(/\s+/).filter(Boolean);
  if (rawWords.length === 0) return [];
  const start = Number.isFinite(cue.start_sec) ? Math.max(0, cue.start_sec) : 0;
  const end = Number.isFinite(cue.end_sec) ? Math.max(start + 0.1, cue.end_sec) : start + 1;
  const weights = rawWords.map((w) => cleanWord(w).length + 1.5);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const duration = end - start;
  const timings: CaptionWordTiming[] = [];
  let cursor = start;
  rawWords.forEach((raw, i) => {
    const weight = weights[i] ?? 1;
    const wordDuration = (weight / total) * duration;
    const wordStart = cursor;
    const wordEnd = i === rawWords.length - 1 ? end : Math.min(end, cursor + wordDuration);
    cursor = wordEnd;
    timings.push({
      text: raw,
      display: raw.toUpperCase(),
      startSec: Math.round(wordStart * 1000) / 1000,
      endSec: Math.round(Math.max(wordEnd, wordStart + 0.05) * 1000) / 1000,
      index: globalStartIndex + i,
      ...(cue.speaker ? { speaker: cue.speaker } : {}),
    });
  });
  return timings;
}

/**
 * Group cue words into pages of at most `wordsPerPage` words (Reels: 1-3 words per line).
 * Every page inherits the cue's start/end boundaries based on its first/last word.
 */
export function paginateCues(cues: CaptionCue[], wordsPerPage = 3): CaptionPage[] {
  const perPage = Math.round(clamp(wordsPerPage, 1, 6));
  const sorted = [...(cues ?? [])]
    .filter((cue) => cue && typeof cue.text === 'string' && cue.text.trim() !== '')
    .map((cue, i) => ({
      ...cue,
      start_sec: Number.isFinite(cue.start_sec) ? Math.max(0, cue.start_sec) : 0,
      end_sec: Number.isFinite(cue.end_sec) ? cue.end_sec : cue.start_sec + 1,
      _order: i,
    }))
    .sort((a, b) => a.start_sec - b.start_sec || a._order - b._order);

  const pages: CaptionPage[] = [];
  let globalWordIndex = 0;
  for (const cue of sorted) {
    const words = estimateWordTimings(cue, globalWordIndex);
    globalWordIndex += words.length;
    if (words.length === 0) continue;
    for (let offset = 0; offset < words.length; offset += perPage) {
      const chunk = words.slice(offset, offset + perPage);
      const first = chunk[0];
      const last = chunk[chunk.length - 1];
      if (!first || !last) continue;
      const pageStart = first.startSec;
      const pageEnd = Math.max(last.endSec, pageStart + 0.15);
      // Tiny overlap-free extension of the last page in a cue keeps it on screen until the cue ends.
      const extendedEnd = offset + perPage >= words.length ? Math.max(pageEnd, cue.end_sec) : pageEnd;
      pages.push({
        index: pages.length,
        startSec: pageStart,
        endSec: extendedEnd,
        words: chunk,
        ...(cue.accentColor ? { accentColor: cue.accentColor } : {}),
        ...(cue.speaker ? { speaker: cue.speaker } : {}),
      });
    }
  }
  return pages;
}

/** Return the page active at `timeSec` (or null). Pages are sorted by start time. */
export function findActivePage(pages: CaptionPage[], timeSec: number, holdSec = 0): CaptionPage | null {
  let lo = 0;
  let hi = pages.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const page = pages[mid];
    if (!page) break;
    if (page.startSec <= timeSec) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const page = candidate >= 0 ? pages[candidate] : null;
  if (!page) return null;
  if (timeSec <= page.endSec + holdSec) return page;
  return null;
}

/** Deterministic pseudo-random number in [0, 1) seeded by integer inputs. */
export function seededRandom(seed: number, salt = 0): number {
  const x = Math.sin(seed * 127.1 + salt * 311.7 + 74.7) * 43758.5453123;
  return x - Math.floor(x);
}

/** 0..1 envelope that spikes at `hitFrame` and decays over `decayFrames`. */
export function shakeEnvelope(frame: number, hitFrame: number, decayFrames = 9): number {
  if (frame < hitFrame) return 0;
  return Math.exp(-(frame - hitFrame) / decayFrames);
}
