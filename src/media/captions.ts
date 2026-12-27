export interface SubtitleCue {
  id?: string;
  start_sec: number;
  end_sec: number;
  /** Dialogue text without voice tags. May contain newlines, speaker prefixes and [bracketed] descriptions. */
  text: string;
  /** Speaker name from WebVTT voice tags when available. */
  speaker?: string;
}

export interface ParsedSubtitles {
  format: 'srt' | 'vtt';
  cues: SubtitleCue[];
  warnings: string[];
}

export class SubtitleParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubtitleParseError';
  }
}

const EPS = 1e-6;

function parseTimestamp(raw: string, allowShortHours = false): number {
  const text = raw.trim();
  const match = allowShortHours
    ? /^(?:(\d{2,}):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(text)
    : /^(\d{2,}):(\d{2}):(\d{2})[.,](\d{3})$/.exec(text);
  if (!match) throw new SubtitleParseError(`Invalid subtitle timestamp "${raw}".`);
  let hours: number;
  let minutes: number;
  let seconds: number;
  let millis: number;
  if (allowShortHours) {
    hours = Number(match[1] ?? 0);
    minutes = Number(match[2]);
    seconds = Number(match[3]);
    millis = Number(match[4]);
  } else {
    hours = Number(match[1]);
    minutes = Number(match[2]);
    seconds = Number(match[3]);
    millis = Number(match[4]);
  }
  if (minutes >= 60 || seconds >= 60) throw new SubtitleParseError(`Timestamp out of range: "${raw}".`);
  return Number((hours * 3600 + minutes * 60 + seconds + millis / 1000).toFixed(3));
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

export function formatSrtTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new SubtitleParseError('Subtitle timestamp must be a non-negative finite number.');
  const totalMs = Math.round(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function formatVttTimestamp(seconds: number): string {
  return formatSrtTimestamp(seconds).replace(',', '.');
}

export function formatAssTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new SubtitleParseError('Subtitle timestamp must be a non-negative finite number.');
  const totalCs = Math.round(seconds * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

/** Remove subtitle markup for reading-speed/line-length checks. */
export function stripCaptionMarkup(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function normalizeCueText(lines: string[]): string {
  return lines.join('\n').replace(/\r/g, '').trim();
}

/** Parse SubRip (.srt) content. Throws SubtitleParseError on malformed blocks. */
export function parseSrt(content: string): ParsedSubtitles {
  const warnings: string[] = [];
  const cues: SubtitleCue[] = [];
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (normalized === '') return { format: 'srt', cues, warnings };
  const blocks = normalized.split(/\n{2,}/);
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const lines = blocks[blockIndex]!.split('\n').map((line) => line.replace(/\s+$/, ''));
    if (lines.every((line) => line.trim() === '')) continue;
    let cursor = 0;
    if (/^\d+$/.test(lines[0]!.trim())) cursor = 1;
    const timing = lines[cursor];
    if (!timing) throw new SubtitleParseError(`SRT block ${blockIndex + 1} has no timing line.`);
    const timeMatch = /^(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/.exec(timing.trim());
    if (!timeMatch) throw new SubtitleParseError(`SRT block ${blockIndex + 1} has an invalid timing line: "${timing}".`);
    const start = parseTimestamp(timeMatch[1]!, false);
    const end = parseTimestamp(timeMatch[2]!, false);
    const text = normalizeCueText(lines.slice(cursor + 1));
    if (text === '') {
      warnings.push(`SRT block ${blockIndex + 1} has no text and was skipped.`);
      continue;
    }
    if (end <= start) throw new SubtitleParseError(`SRT block ${blockIndex + 1} ends before it starts.`);
    cues.push({ start_sec: start, end_sec: end, text });
  }
  cues.sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
  return { format: 'srt', cues, warnings };
}

/** Parse WebVTT (.vtt) content, including voice tags and cue settings. */
export function parseVtt(content: string): ParsedSubtitles {
  const warnings: string[] = [];
  const cues: SubtitleCue[] = [];
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!/^WEBVTT(?:\s|$)/.test(normalized)) throw new SubtitleParseError('WebVTT content must start with "WEBVTT".');
  const blocks = normalized.split(/\n{2,}/);
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const lines = blocks[blockIndex]!.split('\n').map((line) => line.replace(/\s+$/, ''));
    if (blockIndex === 0) {
      // Header may include metadata lines after the WEBVTT signature.
      if (lines[0]!.startsWith('WEBVTT') && lines.length === 1) continue;
      const next = lines.slice(1);
      const joined = next.join('\n');
      if (!joined.includes('-->')) continue;
      lines.splice(0, 1, ...next);
    }
    const first = lines[0]?.trim() ?? '';
    if (first === '' || /^NOTE(?:\s|$)/.test(first) || /^STYLE(?:\s|$)/.test(first) || /^REGION(?:\s|$)/.test(first)) continue;
    let cursor = 0;
    if (!lines[0]!.includes('-->')) cursor = 1;
    const timing = lines[cursor];
    if (!timing || !timing.includes('-->')) {
      warnings.push(`WebVTT block ${blockIndex + 1} has no cue timing and was skipped.`);
      continue;
    }
    const timeMatch = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(timing.trim());
    if (!timeMatch) throw new SubtitleParseError(`WebVTT block ${blockIndex + 1} has an invalid timing line: "${timing}".`);
    const start = parseTimestamp(timeMatch[1]!, true);
    const end = parseTimestamp(timeMatch[2]!, true);
    if (end <= start) throw new SubtitleParseError(`WebVTT block ${blockIndex + 1} ends before it starts.`);
    let text = normalizeCueText(lines.slice(cursor + 1));
    if (text === '') {
      warnings.push(`WebVTT block ${blockIndex + 1} has no text and was skipped.`);
      continue;
    }
    let speaker: string | undefined;
    const voice = /^<v(?:\.[^\s>]+)?\s+([^>]+)>([\s\S]*?)(?:<\/v>)?$/i.exec(text);
    if (voice) {
      speaker = voice[1]!.trim();
      text = voice[2]!.trim();
    }
    cues.push({ start_sec: start, end_sec: end, text, ...(speaker ? { speaker } : {}) });
  }
  cues.sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
  return { format: 'vtt', cues, warnings };
}

export function parseSubtitles(content: string): ParsedSubtitles {
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  return trimmed.startsWith('WEBVTT') ? parseVtt(content) : parseSrt(content);
}

function cleanText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

export function toSrt(cues: SubtitleCue[]): string {
  return (
    cues
      .map((cue, index) => {
        const prefix = cue.speaker && !/^[A-Z][A-Z0-9 .&'()-]{0,31}:\s/.test(cue.text) ? `${cue.speaker.toUpperCase()}: ` : '';
        return `${index + 1}\n${formatSrtTimestamp(cue.start_sec)} --> ${formatSrtTimestamp(cue.end_sec)}\n${prefix}${cleanText(cue.text)}`;
      })
      .join('\n\n') + (cues.length > 0 ? '\n' : '')
  );
}

export function toVtt(cues: SubtitleCue[]): string {
  const lines = ['WEBVTT', ''];
  cues.forEach((cue, index) => {
    const body = cue.speaker ? `<v ${cue.speaker}>${cleanText(cue.text)}` : cleanText(cue.text);
    lines.push(`${index + 1}`, `${formatVttTimestamp(cue.start_sec)} --> ${formatVttTimestamp(cue.end_sec)}`, body, '');
  });
  return lines.join('\n');
}

export interface AssExportOptions {
  width?: number;
  height?: number;
  fontFamily?: string;
  fontSizePx?: number;
  textColor?: string;
  outlineColor?: string;
  outlineWidthPx?: number;
  marginV?: number;
  marginH?: number;
  bold?: boolean;
  uppercase?: boolean;
}

function assColor(hex: string, alpha = 0): string {
  const normalized = hex.replace('#', '').trim();
  const full = normalized.length === 3 ? normalized.split('').map((c) => c + c).join('') : normalized.padEnd(6, '0').slice(0, 6);
  const r = full.slice(0, 2);
  const g = full.slice(2, 4);
  const b = full.slice(4, 6);
  const a = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0');
  // ASS uses &HAABBGGRR (alpha 00 = opaque).
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\n/g, '\\N');
}

/** Export Advanced SubStation Alpha with a broadcast-friendly boxed bottom-center style. */
export function toAss(cues: SubtitleCue[], options: AssExportOptions = {}): string {
  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const fontFamily = options.fontFamily ?? 'Inter';
  const fontSize = options.fontSizePx ?? Math.round(height * 0.045);
  const marginV = options.marginV ?? Math.round(height * 0.22);
  const marginH = options.marginH ?? Math.round(width * 0.08);
  const outline = options.outlineWidthPx ?? Math.max(3, Math.round(fontSize * 0.08));
  const primary = assColor(options.textColor ?? '#FFFFFF', 0);
  const outlineColour = assColor(options.outlineColor ?? '#08080A', 0);
  const backColour = assColor(options.outlineColor ?? '#08080A', 96);
  const bold = options.bold === false ? 0 : -1;
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Vizpex,${fontFamily},${fontSize},${primary},${primary},${outlineColour},${backColour},${bold},0,0,0,100,100,0,0,1,${outline},1,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  for (const cue of cues) {
    const speakerPrefix = cue.speaker && !/^[A-Z][A-Z0-9 .&'()-]{0,31}:\s/.test(cue.text) ? `${cue.speaker.toUpperCase()}: ` : '';
    let body = `${speakerPrefix}${cleanText(cue.text)}`;
    if (options.uppercase) body = body.toUpperCase();
    const dialogue = `Dialogue: 0,${formatAssTimestamp(cue.start_sec)},${formatAssTimestamp(cue.end_sec)},Vizpex,${cue.speaker ?? ''},0,0,0,,${escapeAssText(body)}`;
    lines.push(dialogue);
  }
  lines.push('');
  return lines.join('\n');
}

export interface ShiftOptions {
  minTimeSec?: number;
  dropEmpty?: boolean;
  clampEndSec?: number;
}

/** Shift cues in time while preventing negative starts; returns new cue objects. */
export function shiftCues(cues: SubtitleCue[], deltaSec: number, options: ShiftOptions = {}): SubtitleCue[] {
  if (!Number.isFinite(deltaSec)) throw new SubtitleParseError('Shift delta must be finite.');
  const minTime = options.minTimeSec ?? 0;
  const result: SubtitleCue[] = [];
  for (const cue of cues) {
    let start = Math.max(minTime, cue.start_sec + deltaSec);
    let end = Math.max(minTime, cue.end_sec + deltaSec);
    if (options.clampEndSec !== undefined) {
      start = Math.min(start, options.clampEndSec);
      end = Math.min(end, options.clampEndSec);
    }
    if (end - start <= EPS) {
      if (options.dropEmpty ?? true) continue;
      end = start + 0.001;
    }
    result.push({ ...cue, start_sec: Number(start.toFixed(3)), end_sec: Number(end.toFixed(3)) });
  }
  return result.sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
}
