import type { CaptionStyle } from '../adapter/types.js';
import type { SubtitleCue } from '../media/captions.js';
import { stripCaptionMarkup } from '../media/captions.js';
import { getPreset, resolvePresetId, type DeliveryPreset, type PresetId } from './presets.js';

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface CaptionIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  cue_index?: number;
  details?: Record<string, unknown>;
}

export interface CaptionLintOptions {
  preset: PresetId | DeliveryPreset | string;
  style?: Partial<CaptionStyle>;
  shotChangesSec?: number[];
  /** Override the preset CPS limit, e.g. 17 for Netflix kids content. */
  maxCpsOverride?: number;
  /** Override minimum/maximum WPM, e.g. for alternate language delivery. */
  minWpmOverride?: number;
  maxWpmOverride?: number;
}

export interface CaptionLintReport {
  ok: boolean;
  compliant: boolean;
  preset_id: string;
  preset_label: string;
  cue_count: number;
  error_count: number;
  warning_count: number;
  errors: CaptionIssue[];
  warnings: CaptionIssue[];
  issues: CaptionIssue[];
  metrics: {
    total_cue_duration_sec: number;
    total_visual_characters: number;
    total_spoken_words: number;
    max_cps: number;
    max_wpm: number | null;
    min_wpm: number | null;
  };
  effective_rules: {
    max_cps: number;
    min_wpm: number | null;
    max_wpm: number | null;
    max_lines: number;
    max_chars_per_line: number;
    max_words_per_cue: number | null;
    max_words_per_line: number | null;
    max_duration_sec: number;
    min_duration_sec: number;
    min_gap_sec: number;
    require_speaker_ids: boolean;
    require_non_speech_descriptions: boolean;
  };
}

const SPEAKER_PREFIX = /^[A-Z][A-Z0-9 .&'()/_-]{0,31}:\s+/;
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu;

function round(value: number, digits = 3): number {
  return Math.round(value * 10 ** digits) / 10 ** digits;
}

function parseHexColor(hex: string): [number, number, number] | null {
  const normalized = hex.trim().replace(/^#/, '');
  const full = normalized.length === 3 ? normalized.split('').map((c) => c + c).join('') : normalized;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  return [Number.parseInt(full.slice(0, 2), 16), Number.parseInt(full.slice(2, 4), 16), Number.parseInt(full.slice(4, 6), 16)];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function contrastRatio(foreground: string, background: string): number | null {
  const a = parseHexColor(foreground);
  const b = parseHexColor(background);
  if (!a || !b) return null;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return round((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05), 2);
}

interface CueAnalysis {
  visualText: string;
  visualChars: number;
  spokenWords: string[];
  lineWordCounts: number[];
  hasSpeakerId: boolean;
  hasBracketedDescription: boolean;
  lines: string[];
}

function analyzeCue(cue: SubtitleCue): CueAnalysis {
  const plain = stripCaptionMarkup(cue.text).replace(/\r\n?/g, '\n').trim();
  const lines = plain
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);
  let withoutSpeaker = plain.replace(/\s+/g, ' ').trim();
  const prefix = SPEAKER_PREFIX.exec(withoutSpeaker);
  if (prefix) withoutSpeaker = withoutSpeaker.slice(prefix[0].length).trim();
  const hasSpeakerId = Boolean(cue.speaker && cue.speaker.trim() !== '') || Boolean(prefix);
  const visualText = withoutSpeaker;
  const visualChars = Array.from(visualText.replace(/\s+/g, ' ').trim()).length;
  const spoken = visualText.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  const spokenWords = spoken.match(WORD_PATTERN) ?? [];

  const lineWordCounts = lines.map((line, index) => {
    let target = line;
    if (index === 0) {
      const m = SPEAKER_PREFIX.exec(target);
      if (m) target = target.slice(m[0].length);
    }
    return target.match(WORD_PATTERN)?.length ?? 0;
  });
  return {
    visualText,
    visualChars,
    spokenWords,
    lineWordCounts,
    hasSpeakerId,
    hasBracketedDescription: /\[[^\]]+\]/.test(visualText),
    lines,
  };
}

/**
 * Deterministic caption lint: timing, overlaps, gaps, line/character/word limits,
 * reading speed (CPS + WPM), speaker IDs, non-speech description formatting,
 * shot-change bridging and broadcast contrast.
 */
export function lintCaptions(cues: SubtitleCue[], options: CaptionLintOptions): CaptionLintReport {
  const preset: DeliveryPreset = typeof options.preset === 'string' ? getPreset(options.preset) : options.preset;
  const rules = preset.captions;
  const maxCps = options.maxCpsOverride ?? rules.max_cps;
  const minWpm = options.minWpmOverride ?? rules.min_wpm ?? null;
  const maxWpm = options.maxWpmOverride ?? rules.max_wpm ?? null;
  const requireSpeaker = rules.require_speaker_ids ?? false;
  const requireNonSpeech = rules.require_non_speech_descriptions ?? false;
  const issues: CaptionIssue[] = [];
  const isBroadcast = preset.id.startsWith('broadcast.') || preset.id === 'access.dcmp';
  const ordered = cues
    .map((cue, originalIndex) => ({ cue, originalIndex }))
    .sort((a, b) => a.cue.start_sec - b.cue.start_sec || a.cue.end_sec - b.cue.end_sec);

  const metrics = {
    total_cue_duration_sec: 0,
    total_visual_characters: 0,
    total_spoken_words: 0,
    max_cps: 0,
    max_wpm: null as number | null,
    min_wpm: null as number | null,
  };
  let anyBracketedDescription = false;

  const effective = {
    max_cps: maxCps,
    min_wpm: minWpm,
    max_wpm: maxWpm,
    max_lines: rules.max_lines,
    max_chars_per_line: rules.max_chars_per_line,
    max_words_per_cue: rules.max_words_per_cue ?? null,
    max_words_per_line: rules.max_words_per_line ?? null,
    max_duration_sec: rules.max_duration_sec,
    min_duration_sec: rules.min_duration_sec,
    min_gap_sec: rules.min_gap_sec,
    require_speaker_ids: requireSpeaker,
    require_non_speech_descriptions: requireNonSpeech,
  };

  if (cues.length === 0) {
    issues.push({ severity: 'warning', code: 'captions.empty', message: 'No caption cues were provided.' });
  }

  ordered.forEach(({ cue, originalIndex }, sortedIndex) => {
    const index = originalIndex;
    const duration = cue.end_sec - cue.start_sec;
    const base = { cue_index: index };
    if (!Number.isFinite(cue.start_sec) || !Number.isFinite(cue.end_sec) || cue.start_sec < 0) {
      issues.push({ severity: 'error', code: 'cue.timing_invalid', message: `Cue ${index + 1} has a negative or non-finite timestamp.`, ...base });
      return;
    }
    if (duration <= 0) {
      issues.push({ severity: 'error', code: 'cue.timing_invalid', message: `Cue ${index + 1} ends at or before it starts.`, ...base });
      return;
    }
    metrics.total_cue_duration_sec += duration;
    if (duration < rules.min_duration_sec - 0.0005) {
      issues.push({
        severity: 'error',
        code: 'cue.duration_short',
        message: `Cue ${index + 1} lasts ${round(duration)}s; minimum is ${rules.min_duration_sec}s.`,
        ...base,
        details: { duration_sec: round(duration), min_duration_sec: rules.min_duration_sec },
      });
    }
    if (duration > rules.max_duration_sec + 0.0005) {
      issues.push({
        severity: 'error',
        code: 'cue.duration_long',
        message: `Cue ${index + 1} lasts ${round(duration)}s; maximum is ${rules.max_duration_sec}s.`,
        ...base,
        details: { duration_sec: round(duration), max_duration_sec: rules.max_duration_sec },
      });
    }

    const analysis = analyzeCue(cue);
    if (analysis.hasBracketedDescription) anyBracketedDescription = true;
    metrics.total_visual_characters += analysis.visualChars;
    metrics.total_spoken_words += analysis.spokenWords.length;

    if (analysis.lines.length === 0) {
      issues.push({ severity: 'error', code: 'caption.empty_text', message: `Cue ${index + 1} has no visible text.`, ...base });
      return;
    }
    if (analysis.lines.length > rules.max_lines) {
      issues.push({
        severity: 'error',
        code: 'caption.too_many_lines',
        message: `Cue ${index + 1} has ${analysis.lines.length} lines; maximum is ${rules.max_lines}.`,
        ...base,
        details: { lines: analysis.lines.length, max_lines: rules.max_lines },
      });
    }
    analysis.lines.forEach((line, lineIndex) => {
      const chars = Array.from(line).length;
      if (chars > rules.max_chars_per_line) {
        issues.push({
          severity: 'error',
          code: 'caption.line_too_long',
          message: `Cue ${index + 1}, line ${lineIndex + 1} has ${chars} characters; maximum is ${rules.max_chars_per_line}.`,
          ...base,
          details: { line_index: lineIndex, characters: chars, max_chars_per_line: rules.max_chars_per_line },
        });
      }
      const words = analysis.lineWordCounts[lineIndex] ?? 0;
      if (rules.max_words_per_line !== undefined && words > rules.max_words_per_line) {
        issues.push({
          severity: 'error',
          code: 'caption.too_many_words_per_line',
          message: `Cue ${index + 1}, line ${lineIndex + 1} has ${words} words; maximum is ${rules.max_words_per_line}.`,
          ...base,
          details: { line_index: lineIndex, words, max_words_per_line: rules.max_words_per_line },
        });
      }
    });
    const totalWords = analysis.lineWordCounts.reduce((sum, n) => sum + n, 0);
    if (rules.max_words_per_cue !== undefined && totalWords > rules.max_words_per_cue) {
      issues.push({
        severity: 'error',
        code: 'caption.too_many_words',
        message: `Cue ${index + 1} has ${totalWords} words; maximum is ${rules.max_words_per_cue}.`,
        ...base,
        details: { words: totalWords, max_words_per_cue: rules.max_words_per_cue },
      });
    }

    const cps = round(analysis.visualChars / duration, 2);
    metrics.max_cps = Math.max(metrics.max_cps, cps);
    if (cps > maxCps + 0.05) {
      issues.push({
        severity: 'error',
        code: 'caption.cps_exceeded',
        message: `Cue ${index + 1} reads at ${cps} CPS; maximum is ${maxCps} CPS.`,
        ...base,
        details: { cps, max_cps: maxCps },
      });
    }

    // WPM is only meaningful for phrases of 3+ spoken words; one- or two-word cues
    // otherwise produce artificially high or low extrapolated rates.
    if (analysis.spokenWords.length >= 3) {
      const wpm = round(analysis.spokenWords.length / (duration / 60), 1);
      metrics.max_wpm = metrics.max_wpm === null ? wpm : Math.max(metrics.max_wpm, wpm);
      metrics.min_wpm = metrics.min_wpm === null ? wpm : Math.min(metrics.min_wpm, wpm);
      if (maxWpm !== null && wpm > maxWpm + 0.5) {
        issues.push({
          severity: 'error',
          code: 'caption.wpm_too_fast',
          message: `Cue ${index + 1} reads at ${wpm} WPM; maximum is ${maxWpm} WPM.`,
          ...base,
          details: { wpm, max_wpm: maxWpm },
        });
      }
      if (minWpm !== null && wpm < minWpm - 0.5) {
        issues.push({
          severity: 'error',
          code: 'caption.wpm_too_slow',
          message: `Cue ${index + 1} reads at ${wpm} WPM; minimum is ${minWpm} WPM.`,
          ...base,
          details: { wpm, min_wpm: minWpm },
        });
      }
      if (rules.target_wpm !== undefined && Math.abs(wpm - rules.target_wpm) > 20) {
        issues.push({
          severity: 'info',
          code: 'caption.wpm_off_target',
          message: `Cue ${index + 1} reads at ${wpm} WPM; target is ${rules.target_wpm} WPM.`,
          ...base,
          details: { wpm, target_wpm: rules.target_wpm },
        });
      }
    }

    if (requireSpeaker && !analysis.hasSpeakerId) {
      issues.push({
        severity: 'error',
        code: 'caption.speaker_id_missing',
        message: `Cue ${index + 1} is missing a speaker ID (for example "HOST: ...", or a WebVTT <v HOST> voice tag).`,
        ...base,
      });
    }
    if (requireNonSpeech) {
      const parentheses = /\([^)]+\)/.exec(analysis.visualText);
      if (parentheses) {
        issues.push({
          severity: 'error',
          code: 'caption.non_speech_format',
          message: `Cue ${index + 1} uses parentheses for a non-speech description; use square brackets like [door creaks].`,
          ...base,
        });
      }
    }

    // Gaps and overlaps against the previous cue in time order.
    if (sortedIndex > 0) {
      const previous = ordered[sortedIndex - 1]!.cue;
      const overlap = previous.end_sec - cue.start_sec;
      if (overlap > 0.001) {
        issues.push({
          severity: 'error',
          code: 'cue.overlap',
          message: `Cue ${index + 1} overlaps the previous cue by ${round(overlap, 3)}s.`,
          ...base,
          details: { overlap_sec: round(overlap) },
        });
      } else {
        const gap = cue.start_sec - previous.end_sec;
        if (rules.min_gap_sec > 0 && gap < rules.min_gap_sec - 0.0005) {
          issues.push({
            severity: 'error',
            code: 'cue.gap_short',
            message: `Gap before cue ${index + 1} is ${round(gap, 3)}s; minimum is ${rules.min_gap_sec}s.`,
            ...base,
            details: { gap_sec: round(gap), min_gap_sec: rules.min_gap_sec },
          });
        }
      }
    }
  });

  if (options.shotChangesSec) {
    const cuts = [...options.shotChangesSec].filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
    ordered.forEach(({ cue, originalIndex }) => {
      for (const cut of cuts) {
        if (cut > cue.start_sec + 0.02 && cut < cue.end_sec - 0.02) {
          issues.push({
            severity: 'error',
            code: 'caption.shot_change_bridge',
            message: `Cue ${originalIndex + 1} bridges the shot change at ${round(cut, 3)}s; split or re-time the cue.`,
            cue_index: originalIndex,
            details: { shot_change_sec: round(cut, 3) },
          });
          break;
        }
      }
    });
  }

  if (requireNonSpeech && cues.length > 0 && !anyBracketedDescription) {
    issues.push({
      severity: 'warning',
      code: 'caption.no_non_speech_description',
      message: 'No [bracketed] non-speech descriptions were found. Describe meaningful sounds and music cues in square brackets where they occur.',
    });
  }

  if (options.style && isBroadcast) {
    const style = options.style;
    const textColor = typeof style.text_color === 'string' ? style.text_color : '#FFFFFF';
    const usesBox = typeof style.background_opacity === 'number' && style.background_opacity >= 0.5;
    const backdrop = usesBox
      ? typeof style.background_color === 'string'
        ? style.background_color
        : '#000000'
      : typeof style.stroke_color === 'string'
        ? style.stroke_color
        : '#000000';
    const ratio = contrastRatio(textColor, backdrop);
    if (ratio !== null && ratio < 4.5) {
      issues.push({
        severity: 'error',
        code: 'caption.contrast_low',
        message: `Caption text/backdrop contrast is ${ratio}:1; broadcast captions need at least 4.5:1.`,
        details: { contrast_ratio: ratio, text_color: textColor, backdrop },
      });
    }
  }

  metrics.total_cue_duration_sec = round(metrics.total_cue_duration_sec);
  metrics.max_cps = round(metrics.max_cps, 2);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return {
    ok: errors.length === 0,
    compliant: errors.length === 0 && warnings.length === 0,
    preset_id: preset.id,
    preset_label: preset.label,
    cue_count: cues.length,
    error_count: errors.length,
    warning_count: warnings.length,
    errors,
    warnings,
    issues,
    metrics,
    effective_rules: effective,
  };
}

export interface LoudnessIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface LoudnessReport {
  ok: boolean;
  preset_id: string;
  measured_integrated_lufs: number;
  measured_true_peak_db: number;
  target_integrated_lufs: number;
  target_true_peak_db: number;
  tolerance_lu: number;
  delta_lu: number;
  issues: LoudnessIssue[];
}

/** Compare measured integrated loudness and true peak against a preset. */
export function checkLoudness(integratedLufs: number, truePeakDb: number, presetInput: PresetId | string): LoudnessReport {
  const preset = getPreset(resolvePresetId(presetInput));
  const issues: LoudnessIssue[] = [];
  const delta = round(integratedLufs - preset.audio.integrated_lufs, 2);
  if (!Number.isFinite(integratedLufs)) {
    issues.push({ severity: 'error', code: 'audio.loudness_unmeasured', message: 'Integrated loudness could not be measured.' });
  } else if (Math.abs(delta) > preset.audio.tolerance_lu + 0.0005) {
    issues.push({
      severity: 'error',
      code: 'audio.loudness_out_of_range',
      message: `Integrated loudness ${integratedLufs} LUFS is outside ${preset.audio.integrated_lufs} ±${preset.audio.tolerance_lu} LU.`,
      details: { measured_lufs: integratedLufs, target_lufs: preset.audio.integrated_lufs, tolerance_lu: preset.audio.tolerance_lu },
    });
  }
  if (!Number.isFinite(truePeakDb)) {
    issues.push({ severity: 'error', code: 'audio.true_peak_unmeasured', message: 'True peak could not be measured.' });
  } else if (truePeakDb > preset.audio.true_peak_db + 0.05) {
    issues.push({
      severity: 'error',
      code: 'audio.true_peak_exceeded',
      message: `True peak ${truePeakDb} dBTP exceeds the ${preset.audio.true_peak_db} dBTP ceiling.`,
      details: { measured_true_peak_db: truePeakDb, target_true_peak_db: preset.audio.true_peak_db },
    });
  }
  return {
    ok: issues.length === 0,
    preset_id: preset.id,
    measured_integrated_lufs: integratedLufs,
    measured_true_peak_db: truePeakDb,
    target_integrated_lufs: preset.audio.integrated_lufs,
    target_true_peak_db: preset.audio.true_peak_db,
    tolerance_lu: preset.audio.tolerance_lu,
    delta_lu: delta,
    issues,
  };
}
