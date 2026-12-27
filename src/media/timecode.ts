/**
 * Deterministic timecode math for integer frame rates and NTSC rational rates.
 * Drop-frame timecode is implemented for 29.97, 59.94 and 119.88 fps using
 * the standard 2-frame / 4-frame / 8-frame drop rules (every minute except
 * every tenth minute).
 */

export interface FrameRate {
  /** Exact frame rate numerator. */
  num: number;
  /** Exact frame rate denominator. */
  den: number;
  /** Exact frames per second. */
  fps: number;
  /** Timecode nominal rate (24, 25, 30, 50, 60, 120...). */
  nominal: number;
  /** Whether drop-frame timecode is available for this rate. */
  supportsDropFrame: boolean;
  /** Drop-frame preference used when callers do not specify one. */
  dropFrameDefault: boolean;
  /** Frames dropped at the start of each non-tenth minute. */
  dropFrames: number;
  /** Canonical FFmpeg rate string, e.g. "30000/1001". */
  ffmpegRate: string;
  /** Canonical decimal label, e.g. "29.97". */
  label: string;
}

export interface ParseFrameRateOptions {
  dropFrame?: boolean;
}

export interface TimecodeOptions {
  dropFrame?: boolean;
}

export class TimecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimecodeError';
  }
}

const DECIMAL_RATE_TABLE: Array<{ match: string[]; num: number; den: number; label: string }> = [
  { match: ['23.976', '23.98', '24000/1001', '23.976023976'], num: 24_000, den: 1001, label: '23.976' },
  { match: ['29.97', '29.970', '30000/1001', '29.97002997'], num: 30_000, den: 1001, label: '29.97' },
  { match: ['59.94', '59.940', '60000/1001', '59.94005994'], num: 60_000, den: 1001, label: '59.94' },
  { match: ['47.952', '47.95', '48000/1001'], num: 48_000, den: 1001, label: '47.952' },
  { match: ['119.88', '119.880', '120000/1001'], num: 120_000, den: 1001, label: '119.88' },
];

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function simplify(num: number, den: number): { num: number; den: number } {
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

function buildFrameRate(num: number, den: number, label?: string, dropFrameOption?: boolean): FrameRate {
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
    throw new TimecodeError(`Frame rate must be positive; received ${num}/${den}.`);
  }
  const reduced = simplify(num, den);
  const fps = reduced.num / reduced.den;
  const nominal = Math.round(fps);
  if (nominal < 1 || nominal > 240) throw new TimecodeError(`Frame rate ${fps} is outside the supported range 1–240 fps.`);
  const isNtsc = reduced.den === 1001 && reduced.num % 1000 === 0;
  const dropCapable = isNtsc && (nominal === 30 || nominal === 60 || nominal === 120);
  if (dropFrameOption === true && !dropCapable) {
    throw new TimecodeError(`Drop-frame timecode is not defined for ${fps} fps.`);
  }
  return {
    num: reduced.num,
    den: reduced.den,
    fps,
    nominal,
    supportsDropFrame: dropCapable,
    dropFrameDefault: dropCapable && dropFrameOption !== false,
    dropFrames: dropCapable ? (nominal / 30) * 2 : 0,
    ffmpegRate: `${reduced.num}/${reduced.den}`,
    label: label ?? (reduced.den === 1 ? String(reduced.num) : String(Number(fps.toFixed(3)))),
  };
}

/** Parse "29.97", "29.97df", "30000/1001", "23.976", "24", 30, ... */
export function parseFrameRate(input: string | number, options: ParseFrameRateOptions = {}): FrameRate {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) throw new TimecodeError(`Invalid frame rate: ${String(input)}.`);
    input = String(input);
  }
  const trimmed = input.trim().toLowerCase().replace(/\s+/g, '');
  if (trimmed === '') throw new TimecodeError('Frame rate cannot be empty.');
  let forceDrop = options.dropFrame;
  let rateText = trimmed;
  if (rateText.endsWith('ndf')) {
    if (options.dropFrame === true) throw new TimecodeError('Conflicting drop-frame options for non-drop rate.');
    forceDrop = false;
    rateText = rateText.slice(0, -3);
  } else if (rateText.endsWith('df')) {
    forceDrop = true;
    rateText = rateText.slice(0, -2);
  }

  const known = DECIMAL_RATE_TABLE.find((entry) => entry.match.includes(rateText));
  if (known) return buildFrameRate(known.num, known.den, known.label, forceDrop);

  const fraction = /^(\d+)\/(\d+)$/.exec(rateText);
  if (fraction) {
    return buildFrameRate(Number(fraction[1]), Number(fraction[2]), undefined, forceDrop);
  }
  if (/^\d+(\.\d+)?$/.test(rateText)) {
    const value = Number(rateText);
    if (!Number.isFinite(value) || value <= 0) throw new TimecodeError(`Invalid frame rate: ${input}.`);
    if (Number.isInteger(value)) return buildFrameRate(value, 1, String(value), forceDrop);
    // Exact decimal rational (e.g. 12.5 -> 25/2), capped to a practical denominator.
    const decimals = (rateText.split('.')[1] ?? '').length;
    const scale = 10 ** Math.min(decimals, 6);
    return buildFrameRate(Math.round(value * scale), scale, rateText, forceDrop);
  }
  throw new TimecodeError(`Unsupported frame rate format "${input}".`);
}

export function framesToSeconds(frames: number, fps: FrameRate | string | number): number {
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps) : fps;
  if (!Number.isFinite(frames)) throw new TimecodeError('frames must be finite.');
  return (frames * rate.den) / rate.num;
}

export type FrameRounding = 'round' | 'floor' | 'ceil';

export function secondsToFrames(seconds: number, fps: FrameRate | string | number, rounding: FrameRounding = 'round'): number {
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps) : fps;
  if (!Number.isFinite(seconds)) throw new TimecodeError('seconds must be finite.');
  const exact = (seconds * rate.num) / rate.den;
  const fn = rounding === 'floor' ? Math.floor : rounding === 'ceil' ? Math.ceil : Math.round;
  const frames = fn(exact);
  return Object.is(frames, -0) ? 0 : frames;
}

function shouldDrop(rate: FrameRate, options: TimecodeOptions): boolean {
  const requested = options.dropFrame ?? rate.dropFrameDefault ?? rate.supportsDropFrame;
  if (requested && !rate.supportsDropFrame) {
    throw new TimecodeError(`Drop-frame timecode is not defined for ${rate.fps} fps.`);
  }
  return requested;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/**
 * Convert an integer frame count to SMPTE timecode.
 * Drop-frame uses ";" before frames; non-drop uses ":".
 */
export function formatTimecode(frameNumber: number, fps: FrameRate | string | number, options: TimecodeOptions = {}): string {
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps, options.dropFrame !== undefined ? { dropFrame: options.dropFrame } : {}) : fps;
  if (!Number.isInteger(frameNumber)) throw new TimecodeError(`frameNumber must be an integer; received ${frameNumber}.`);
  if (frameNumber < 0) throw new TimecodeError('Negative timecode is not supported.');
  const drop = shouldDrop(rate, options);
  const nominal = rate.nominal;
  let counted = frameNumber;

  if (drop) {
    const dropFrames = rate.dropFrames;
    const framesPerMinute = nominal * 60 - dropFrames;
    const framesPer10Minutes = nominal * 600 - dropFrames * 9;
    const tenMinuteBlocks = Math.floor(counted / framesPer10Minutes);
    const remainder = counted % framesPer10Minutes;
    counted += dropFrames * 9 * tenMinuteBlocks;
    if (remainder > dropFrames) {
      counted += dropFrames * Math.floor((remainder - dropFrames) / framesPerMinute);
    }
  }

  const frames = counted % nominal;
  const totalSeconds = Math.floor(counted / nominal);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const separator = drop ? ';' : ':';
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(frames)}`;
}

/**
 * Parse SMPTE timecode to an integer frame count. The frame separator selects
 * drop-frame (`;` or `,`) versus non-drop (`:`), unless overridden by options.
 */
export function parseTimecode(timecode: string, fps: FrameRate | string | number, options: TimecodeOptions = {}): number {
  if (typeof timecode !== 'string') throw new TimecodeError('Timecode must be a string.');
  const raw = timecode.trim();
  const match = /^(\d{2,}):(\d{2}):(\d{2})([:;,])(\d{2,})$/.exec(raw);
  if (!match) throw new TimecodeError(`Invalid timecode "${timecode}". Expected HH:MM:SS:FF or HH:MM:SS;FF.`);
  const usesDropSeparator = match[4] === ';' || match[4] === ',';
  if (options.dropFrame !== undefined && options.dropFrame !== usesDropSeparator) {
    throw new TimecodeError(`Timecode "${raw}" separator conflicts with dropFrame=${String(options.dropFrame)}.`);
  }
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps, { dropFrame: usesDropSeparator }) : fps;
  const drop = usesDropSeparator;
  if (drop && !rate.supportsDropFrame) throw new TimecodeError(`Drop-frame timecode is not defined for ${rate.fps} fps.`);

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frames = Number(match[5]);
  const nominal = rate.nominal;
  if (minutes >= 60 || seconds >= 60) throw new TimecodeError(`Minutes and seconds must be below 60 in "${raw}".`);
  if (frames >= nominal) throw new TimecodeError(`Frame field ${frames} must be below ${nominal} for ${rate.fps} fps timecode.`);

  if (!drop) {
    return ((hours * 60 + minutes) * 60 + seconds) * nominal + frames;
  }
  // Drop-frame skips frame labels 00..(dropFrames-1) at every minute not divisible by 10.
  if (seconds === 0 && minutes % 10 !== 0 && frames < rate.dropFrames) {
    throw new TimecodeError(`"${raw}" is an invalid drop-frame timecode: those frame labels are skipped.`);
  }
  const totalMinutes = hours * 60 + minutes;
  const droppedMinutes = totalMinutes - Math.floor(totalMinutes / 10);
  return ((hours * 3600 + minutes * 60 + seconds) * nominal + frames) - rate.dropFrames * droppedMinutes;
}

export function timecodeToSeconds(timecode: string, fps: FrameRate | string | number, options: TimecodeOptions = {}): number {
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps, { dropFrame: options.dropFrame }) : fps;
  return framesToSeconds(parseTimecode(timecode, rate, options), rate);
}

export function secondsToTimecode(seconds: number, fps: FrameRate | string | number, options: TimecodeOptions = {}): string {
  const rate = typeof fps === 'string' || typeof fps === 'number' ? parseFrameRate(fps, { dropFrame: options.dropFrame }) : fps;
  return formatTimecode(secondsToFrames(seconds, rate, 'round'), rate, options);
}

/** Human-readable duration (HH:MM:SS.mmm) for reports. */
export function formatClock(seconds: number, digits = 3): string {
  if (!Number.isFinite(seconds)) throw new TimecodeError('seconds must be finite.');
  const sign = seconds < 0 ? '-' : '';
  const abs = Math.abs(seconds);
  const hours = Math.floor(abs / 3600);
  const minutes = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  const secText = digits > 0 ? secs.toFixed(digits).padStart(3 + digits, '0') : String(Math.floor(secs)).padStart(2, '0');
  return `${sign}${pad(hours)}:${pad(minutes)}:${secText}`;
}
