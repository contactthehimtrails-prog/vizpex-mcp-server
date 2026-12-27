import { describe, expect, it } from 'vitest';
import {
  PRESET_IDS,
  getPreset,
  isRectInsideSafeArea,
  listPresets,
  resolvePresetId,
  safeRectForPreset,
  safeRectPixels,
} from '../src/presets/presets.js';
import { checkLoudness, contrastRatio, lintCaptions } from '../src/presets/compliance.js';
import {
  SubtitleParseError,
  formatAssTimestamp,
  formatSrtTimestamp,
  formatVttTimestamp,
  parseSrt,
  parseSubtitles,
  parseVtt,
  shiftCues,
  stripCaptionMarkup,
  toAss,
  toSrt,
  toVtt,
} from '../src/media/captions.js';
import {
  TimecodeError,
  formatClock,
  formatTimecode,
  framesToSeconds,
  parseFrameRate,
  parseTimecode,
  secondsToFrames,
  secondsToTimecode,
  timecodeToSeconds,
} from '../src/media/timecode.js';

describe('delivery presets', () => {
  it('defines exactly six presets in a stable order', () => {
    expect([...PRESET_IDS]).toEqual([
      'social.reels_tiktok_shorts',
      'social.youtube_landscape',
      'social.square_feed',
      'broadcast.netflix',
      'broadcast.bbc',
      'access.dcmp',
    ]);
    expect(listPresets().map((p) => p.id)).toEqual([...PRESET_IDS]);
    expect(getPreset('reels').id).toBe('social.reels_tiktok_shorts');
  });

  it('matches the Reels / TikTok / Shorts specification', () => {
    const p = getPreset('social.reels_tiktok_shorts');
    expect(p).toMatchObject({
      width: 1080,
      height: 1920,
      aspect_ratio: '9:16',
      fps_options: [30, 60],
      default_fps: 30,
      safe_area: { top_pct: 14, bottom_pct: 22, left_pct: 0, right_pct: 15 },
      burn_in_captions: true,
      caption_sidecar_formats: ['srt'],
    });
    expect(p.video).toMatchObject({ codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709' });
    expect(p.audio).toMatchObject({ integrated_lufs: -14, true_peak_db: -1, tolerance_lu: 1, codec: 'aac', sample_rate: 48000, channels: 2 });
    expect(p.captions).toMatchObject({
      max_cps: 35,
      max_lines: 1,
      max_chars_per_line: 24,
      max_words_per_line: 3,
      max_words_per_cue: 3,
      min_duration_sec: 0.2,
      max_duration_sec: 2.5,
      min_gap_sec: 0,
    });
    expect(safeRectForPreset(p)).toEqual({ x: 0, y: 0.14, width: 0.85, height: 0.64 });
    expect(safeRectPixels(p)).toEqual({ left: 0, top: 269, right: 162, bottom: 422, width: 918, height: 1229 });
    expect(isRectInsideSafeArea({ x: 0.05, y: 0.2, width: 0.7, height: 0.5 }, p)).toBe(true);
    expect(isRectInsideSafeArea({ x: 0, y: 0.1, width: 0.5, height: 0.5 }, p)).toBe(false);
    expect(isRectInsideSafeArea({ x: 0.5, y: 0.3, width: 0.4, height: 0.3 }, p)).toBe(false);
    expect(isRectInsideSafeArea({ x: 0.0, y: 0.14, width: 0.85, height: 0.64 }, p)).toBe(true);
  });

  it('matches the YouTube landscape specification', () => {
    const p = getPreset('social.youtube_landscape');
    expect(p).toMatchObject({
      width: 1920,
      height: 1080,
      aspect_ratio: '16:9',
      fps_options: [24, 30, 60],
      default_fps: 30,
      burn_in_captions: false,
      caption_sidecar_formats: ['srt', 'vtt'],
    });
    expect(p.safe_area).toMatchObject({ top_pct: 5, bottom_pct: 5, left_pct: 5, right_pct: 5, title_safe_pct: 90 });
    expect(p.video).toMatchObject({ codec: 'h264', pixel_format: 'yuv420p', container: 'mp4' });
    expect(p.audio).toMatchObject({ integrated_lufs: -14, true_peak_db: -1, tolerance_lu: 1, codec: 'aac' });
    expect(p.captions).toMatchObject({ max_cps: 20, max_lines: 2, max_chars_per_line: 42, min_duration_sec: 0.5, max_duration_sec: 7 });
    expect(safeRectPixels(p)).toMatchObject({ left: 96, top: 54, right: 96, bottom: 54, width: 1728, height: 972 });
  });

  it('matches the square feed specification', () => {
    const p = getPreset('social.square_feed');
    expect(p).toMatchObject({ width: 1080, height: 1080, aspect_ratio: '1:1', fps_options: [30], default_fps: 30, burn_in_captions: true });
    expect(p.caption_sidecar_formats).toEqual(['srt']);
    expect(p.audio).toMatchObject({ integrated_lufs: -14, true_peak_db: -1, tolerance_lu: 1 });
    expect(p.captions).toMatchObject({ max_cps: 20, max_lines: 2, max_chars_per_line: 32, max_words_per_cue: 8, min_duration_sec: 0.5, max_duration_sec: 6 });
  });

  it('matches the Netflix broadcast specification', () => {
    const p = getPreset('broadcast.netflix');
    expect(p).toMatchObject({
      width: 3840,
      height: 2160,
      aspect_ratio: '16:9',
      fps_options: [23.976, 24, 25, 29.97, 30],
      default_fps: 24,
      burn_in_captions: false,
    });
    expect(p.video).toMatchObject({ codec: 'prores', pixel_format: 'yuv422p10le', container: 'mov', color_space: 'bt709' });
    expect(p.audio).toMatchObject({ codec: 'pcm_s24le', sample_rate: 48000, channels: 2, integrated_lufs: -27, true_peak_db: -2, tolerance_lu: 2 });
    expect(p.safe_area).toMatchObject({ top_pct: 5, bottom_pct: 5, left_pct: 5, right_pct: 5, title_safe_pct: 90 });
    expect(p.captions).toMatchObject({
      max_cps: 20,
      max_lines: 2,
      max_chars_per_line: 42,
      min_duration_sec: 0.833,
      max_duration_sec: 7,
      min_gap_sec: 0.083,
    });
    expect(p.caption_sidecar_formats).toEqual(['srt', 'vtt', 'ass']);
  });

  it('matches the BBC broadcast specification', () => {
    const p = getPreset('broadcast.bbc');
    expect(p).toMatchObject({ width: 1920, height: 1080, fps_options: [25, 30], default_fps: 25, burn_in_captions: false });
    expect(p.video).toMatchObject({ codec: 'h264', pixel_format: 'yuv420p', container: 'mp4' });
    expect(p.audio).toMatchObject({ codec: 'pcm_s24le', sample_rate: 48000, integrated_lufs: -23, true_peak_db: -1, tolerance_lu: 0.5 });
    expect(p.captions).toMatchObject({
      max_cps: 17,
      min_wpm: 160,
      max_wpm: 180,
      target_wpm: 170,
      max_lines: 2,
      max_chars_per_line: 37,
      min_duration_sec: 0.8,
      max_duration_sec: 7,
      min_gap_sec: 0.08,
    });
    expect(p.caption_sidecar_formats).toEqual(['srt', 'vtt', 'ass']);
  });

  it('matches the DCMP accessible specification', () => {
    const p = getPreset('access.dcmp');
    expect(p).toMatchObject({
      width: 1920,
      height: 1080,
      fps_options: [23.976, 24, 25, 29.97, 30],
      default_fps: 30,
      burn_in_captions: false,
    });
    expect(p.audio).toMatchObject({ codec: 'aac', integrated_lufs: -23, true_peak_db: -2, tolerance_lu: 2 });
    expect(p.captions).toMatchObject({
      max_cps: 17,
      min_wpm: 150,
      max_wpm: 180,
      target_wpm: 160,
      max_lines: 3,
      max_chars_per_line: 32,
      min_duration_sec: 0.8,
      max_duration_sec: 7,
      min_gap_sec: 0.08,
      require_speaker_ids: true,
      require_non_speech_descriptions: true,
    });
    expect(p.caption_sidecar_formats).toEqual(['srt', 'vtt', 'ass']);
  });

  it('resolves aliases, slugs and ids and rejects unknown presets', () => {
    const cases: Array<[string, string]> = [
      ['reels', 'social.reels_tiktok_shorts'],
      ['tiktok', 'social.reels_tiktok_shorts'],
      ['shorts', 'social.reels_tiktok_shorts'],
      ['vertical', 'social.reels_tiktok_shorts'],
      ['reels_tiktok_shorts', 'social.reels_tiktok_shorts'],
      ['social-reels-tiktok-shorts', 'social.reels_tiktok_shorts'],
      ['social.reels', 'social.reels_tiktok_shorts'],
      ['social.reels.tiktok.shorts', 'social.reels_tiktok_shorts'],
      ['youtube', 'social.youtube_landscape'],
      ['landscape', 'social.youtube_landscape'],
      ['youtube_landscape', 'social.youtube_landscape'],
      ['social_youtube_landscape', 'social.youtube_landscape'],
      ['social.youtube', 'social.youtube_landscape'],
      ['square', 'social.square_feed'],
      ['square_feed', 'social.square_feed'],
      ['social.square', 'social.square_feed'],
      ['netflix', 'broadcast.netflix'],
      ['broadcast.netflix', 'broadcast.netflix'],
      ['broadcast-netflix', 'broadcast.netflix'],
      ['bbc', 'broadcast.bbc'],
      ['dcmp', 'access.dcmp'],
      ['accessible', 'access.dcmp'],
      ['access.dcmp', 'access.dcmp'],
      ['  Social.YouTube_Landscape ', 'social.youtube_landscape'],
    ];
    for (const [input, expected] of cases) expect(resolvePresetId(input), input).toBe(expected);
    expect(resolvePresetId(undefined)).toBe('social.reels_tiktok_shorts');
    expect(() => resolvePresetId('vimeo')).toThrow(/Unknown delivery preset/);
  });
});

describe('caption compliance lint', () => {
  it('accepts a compliant reel caption and reports metrics', () => {
    const report = lintCaptions([{ start_sec: 0, end_sec: 0.7, text: 'Make it fast' }], { preset: 'social.reels_tiktok_shorts' });
    expect(report.ok).toBe(true);
    expect(report.compliant).toBe(true);
    expect(report.preset_id).toBe('social.reels_tiktok_shorts');
    expect(report.error_count).toBe(0);
    expect(report.cue_count).toBe(1);
    expect(report.metrics.max_cps).toBeCloseTo(17.14, 2);
    expect(report.effective_rules).toMatchObject({ max_cps: 35, max_lines: 1, max_chars_per_line: 24, max_words_per_cue: 3, max_words_per_line: 3 });
  });

  it('flags CPS, line count, character and word limits on Reels', () => {
    const fast = lintCaptions([{ start_sec: 0, end_sec: 0.5, text: 'SUPERCALIFRAGILISTICEXPIALIDOCIOUS' }], { preset: 'reels' });
    expect(fast.ok).toBe(false);
    expect(fast.errors.map((e) => e.code)).toEqual(expect.arrayContaining(['caption.cps_exceeded', 'caption.line_too_long']));
    const cpsIssue = fast.errors.find((e) => e.code === 'caption.cps_exceeded');
    expect(cpsIssue?.details).toMatchObject({ cps: 68, max_cps: 35 });
    expect(cpsIssue?.cue_index).toBe(0);

    const multi = lintCaptions([{ start_sec: 0, end_sec: 1.5, text: 'Hello there my friend\nGeneral Kenobi' }], { preset: 'reels' });
    const codes = multi.errors.map((e) => e.code);
    expect(codes).toContain('caption.too_many_lines');
    expect(codes).toContain('caption.too_many_words_per_line');
    expect(codes).toContain('caption.too_many_words');

    const override = lintCaptions([{ start_sec: 0, end_sec: 0.5, text: 'SUPERCALIFRAGILISTICEXPIALIDOCIOUS' }], { preset: 'reels', maxCpsOverride: 80 });
    expect(override.error_count).toBeGreaterThan(0);
    expect(override.errors.some((e) => e.code === 'caption.cps_exceeded')).toBe(false);
    expect(override.effective_rules.max_cps).toBe(80);
  });

  it('reports empty caption sets as a warning, not an error', () => {
    const report = lintCaptions([], { preset: 'youtube' });
    expect(report.ok).toBe(true);
    expect(report.compliant).toBe(false);
    expect(report.warnings.map((w) => w.code)).toEqual(['captions.empty']);
  });

  it('detects timing problems, overlaps and too-small gaps', () => {
    const timing = lintCaptions(
      [
        { start_sec: 2, end_sec: 1, text: 'Backwards' },
        { start_sec: -1, end_sec: 1, text: 'Negative' },
        { start_sec: 0, end_sec: 0.2, text: 'Too short' },
      ],
      { preset: 'netflix' },
    );
    const codes = timing.errors.map((e) => e.code);
    expect(codes.filter((c) => c === 'cue.timing_invalid')).toHaveLength(2);
    expect(codes).toContain('cue.duration_short');

    const long = lintCaptions([{ start_sec: 0, end_sec: 8, text: 'Way too long' }], { preset: 'netflix' });
    expect(long.errors.map((e) => e.code)).toContain('cue.duration_long');

    const overlap = lintCaptions(
      [
        { start_sec: 0, end_sec: 2, text: 'First line' },
        { start_sec: 1.5, end_sec: 3.5, text: 'Second line' },
      ],
      { preset: 'netflix' },
    );
    const overlapIssue = overlap.errors.find((e) => e.code === 'cue.overlap');
    expect(overlapIssue?.details).toMatchObject({ overlap_sec: 0.5 });
    expect(overlapIssue?.cue_index).toBe(1);

    const gap = lintCaptions(
      [
        { start_sec: 0, end_sec: 1.5, text: 'First line' },
        { start_sec: 1.55, end_sec: 3, text: 'Second line' },
      ],
      { preset: 'netflix' },
    );
    expect(gap.errors.map((e) => e.code)).toContain('cue.gap_short');
  });

  it('enforces BBC reading speed and line limits', () => {
    const slow = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'One two three' }], { preset: 'bbc' });
    const slowIssue = slow.errors.find((e) => e.code === 'caption.wpm_too_slow');
    expect(slowIssue?.details).toMatchObject({ wpm: 90, min_wpm: 160 });

    const fast = lintCaptions([{ start_sec: 0, end_sec: 1.2, text: 'One two three four' }], { preset: 'bbc' });
    const fastIssue = fast.errors.find((e) => e.code === 'caption.wpm_too_fast');
    expect(fastIssue?.details).toMatchObject({ wpm: 200, max_wpm: 180 });
    expect(fast.metrics.max_wpm).toBe(200);

    const good = lintCaptions([{ start_sec: 0, end_sec: 1.5, text: 'One two three four' }], { preset: 'bbc' });
    expect(good.errors.filter((e) => e.code.startsWith('caption.wpm'))).toHaveLength(0);
    expect(good.metrics.max_wpm).toBe(160);

    const tooLong = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'This single line is definitely longer than thirty-seven characters' }], { preset: 'bbc' });
    expect(tooLong.errors.map((e) => e.code)).toContain('caption.line_too_long');

    const offTarget = lintCaptions([{ start_sec: 0, end_sec: 2.3, text: 'One two three' }], { preset: 'bbc' });
    expect(offTarget.issues.some((i) => i.code === 'caption.wpm_off_target' && i.severity === 'info')).toBe(true);
  });

  it('enforces DCMP speaker IDs, bracketed non-speech text and 3-line allowance', () => {
    const missing = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'Welcome to the course today.' }], { preset: 'dcmp' });
    const missingCodes = missing.errors.map((e) => e.code);
    expect(missingCodes).toContain('caption.speaker_id_missing');
    expect(missing.warnings.map((w) => w.code)).toContain('caption.no_non_speech_description');
    expect(missing.effective_rules).toMatchObject({ max_lines: 3, max_cps: 17, min_wpm: 150, max_wpm: 180, require_speaker_ids: true, require_non_speech_descriptions: true });

    const compliant = lintCaptions(
      [
        { start_sec: 0, end_sec: 1.6, text: 'NARRATOR: Welcome to the team.' },
        { start_sec: 2, end_sec: 3.5, text: 'NARRATOR: [door creaks]' },
      ],
      { preset: 'dcmp' },
    );
    expect(compliant.errors).toEqual([]);
    expect(compliant.ok).toBe(true);
    expect(compliant.compliant).toBe(true);

    const threeLines = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'NARRATOR: Welcome\nto the course\ntoday.' }], { preset: 'dcmp' });
    expect(threeLines.errors.some((e) => e.code === 'caption.too_many_lines')).toBe(false);

    const fourLines = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'NARRATOR: One\ntwo\nthree\nfour' }], { preset: 'dcmp' });
    expect(fourLines.errors.some((e) => e.code === 'caption.too_many_lines')).toBe(true);

    const parentheses = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'NARRATOR: (door creaks) Hello there friend.' }], { preset: 'dcmp' });
    expect(parentheses.errors.map((e) => e.code)).toContain('caption.non_speech_format');
    expect(parentheses.warnings.map((w) => w.code)).toContain('caption.no_non_speech_description');

    const voice = lintCaptions([{ start_sec: 0, end_sec: 1.6, text: 'Welcome to the team.', speaker: 'NARRATOR' }], { preset: 'dcmp' });
    expect(voice.errors.some((e) => e.code === 'caption.speaker_id_missing')).toBe(false);
  });

  it('flags captions that bridge a shot change', () => {
    const report = lintCaptions([{ start_sec: 0, end_sec: 4, text: 'This caption spans across the cut.' }], {
      preset: 'netflix',
      shotChangesSec: [2],
    });
    const bridge = report.errors.find((e) => e.code === 'caption.shot_change_bridge');
    expect(bridge?.details).toMatchObject({ shot_change_sec: 2 });
    const unaffected = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'Before the cut.' }], { preset: 'netflix', shotChangesSec: [2] });
    expect(unaffected.errors.some((e) => e.code === 'caption.shot_change_bridge')).toBe(false);
  });

  it('checks broadcast caption contrast when a style is supplied', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBe(21);
    expect(contrastRatio('#777777', '#888888')).toBeLessThan(1.5);
    expect(contrastRatio('not-a-colour', '#000000')).toBeNull();
    const low = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'Hello world' }], {
      preset: 'netflix',
      style: { text_color: '#777777', background_color: '#888888', background_opacity: 0.8 },
    });
    expect(low.errors.map((e) => e.code)).toContain('caption.contrast_low');
    const high = lintCaptions([{ start_sec: 0, end_sec: 2, text: 'Hello world' }], {
      preset: 'netflix',
      style: { text_color: '#FFFFFF', background_color: '#000000', background_opacity: 0.8 },
    });
    expect(high.errors.some((e) => e.code === 'caption.contrast_low')).toBe(false);
    const reels = lintCaptions([{ start_sec: 0, end_sec: 1, text: 'Hello world' }], {
      preset: 'reels',
      style: { text_color: '#777777', background_color: '#888888', background_opacity: 1 },
    });
    expect(reels.errors.some((e) => e.code === 'caption.contrast_low')).toBe(false);
  });
});

describe('loudness compliance', () => {
  it('passes compliant measurements for every preset', () => {
    expect(checkLoudness(-14, -1, 'reels').ok).toBe(true);
    expect(checkLoudness(-14, -1, 'youtube').ok).toBe(true);
    expect(checkLoudness(-27, -2, 'netflix').ok).toBe(true);
    expect(checkLoudness(-23, -1, 'bbc').ok).toBe(true);
    expect(checkLoudness(-23, -2, 'dcmp').ok).toBe(true);
  });

  it('uses preset-specific tolerances and true-peak ceilings', () => {
    expect(checkLoudness(-25, -2, 'netflix').ok).toBe(true);
    const netflixOff = checkLoudness(-24.9, -2, 'netflix');
    expect(netflixOff.ok).toBe(false);
    expect(netflixOff.issues.map((i) => i.code)).toEqual(['audio.loudness_out_of_range']);
    expect(netflixOff.delta_lu).toBe(2.1);
    expect(netflixOff.issues[0]?.severity).toBe('error');

    const bbcHot = checkLoudness(-23.6, -0.9, 'bbc');
    expect(bbcHot.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['audio.loudness_out_of_range', 'audio.true_peak_exceeded']));

    const bbcPeak = checkLoudness(-23, -0.96, 'bbc');
    expect(bbcPeak.ok).toBe(true);
    const bbcPeakBad = checkLoudness(-23, -0.94, 'bbc');
    expect(bbcPeakBad.ok).toBe(false);
    expect(bbcPeakBad.issues.map((i) => i.code)).toEqual(['audio.true_peak_exceeded']);
  });

  it('flags unmeasured values', () => {
    const report = checkLoudness(Number.NaN, Number.NaN, 'netflix');
    expect(report.ok).toBe(false);
    expect(report.issues.map((i) => i.code)).toEqual(['audio.loudness_unmeasured', 'audio.true_peak_unmeasured']);
  });
});

describe('subtitle parsing and formatting', () => {
  const cues = [
    { start_sec: 0.5, end_sec: 2.25, text: 'First cue' },
    { start_sec: 3, end_sec: 4.125, text: 'Second\nline', speaker: 'Host' },
  ];

  it('formats timestamps for SRT, VTT and ASS', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(3661.5)).toBe('01:01:01,500');
    expect(formatVttTimestamp(62.05)).toBe('00:01:02.050');
    expect(formatAssTimestamp(65.126)).toBe('0:01:05.13');
    expect(() => formatSrtTimestamp(-1)).toThrow(SubtitleParseError);
    expect(() => formatAssTimestamp(Number.NaN)).toThrow(SubtitleParseError);
  });

  it('round-trips cues through SRT', () => {
    const srt = toSrt(cues);
    expect(srt).toContain('1\n00:00:00,500 --> 00:00:02,250\nFirst cue');
    expect(srt).toContain('2\n00:00:03,000 --> 00:00:04,125\nHOST: Second\nline');
    const parsed = parseSrt(`\uFEFF${srt}`);
    expect(parsed.format).toBe('srt');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.cues).toEqual([
      { start_sec: 0.5, end_sec: 2.25, text: 'First cue' },
      { start_sec: 3, end_sec: 4.125, text: 'HOST: Second\nline' },
    ]);
    expect(toSrt([])).toBe('');
  });

  it('round-trips cues through WebVTT with voice tags', () => {
    const vtt = toVtt(cues);
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('<v Host>Second\nline');
    const parsed = parseVtt(vtt);
    expect(parsed.format).toBe('vtt');
    expect(parsed.cues).toEqual([
      { start_sec: 0.5, end_sec: 2.25, text: 'First cue' },
      { start_sec: 3, end_sec: 4.125, text: 'Second\nline', speaker: 'Host' },
    ]);
    const withoutSpeaker = toVtt([{ start_sec: 0, end_sec: 1, text: 'HOST: Already prefixed', speaker: 'Host' }]);
    // toVtt keeps voice tag and text as-is; parseVtt strips the voice tag and keeps the prefix.
    const reparsed = parseVtt(withoutSpeaker);
    expect(reparsed.cues[0]).toMatchObject({ speaker: 'Host', text: 'HOST: Already prefixed' });
  });

  it('parses VTT headers, notes and cue identifiers and handles short timestamps', () => {
    const content = ['WEBVTT - Title', '', 'NOTE a comment', '', 'cue-1', '00:01.000 --> 00:02.500 align:start', 'Hello <i>there</i>', '', '00:00:03.000 --> 00:00:04.000', 'Bye'].join('\n');
    const parsed = parseVtt(content);
    expect(parsed.cues).toHaveLength(2);
    expect(parsed.cues[0]).toMatchObject({ start_sec: 1, end_sec: 2.5, text: 'Hello <i>there</i>' });
    expect(parsed.cues[1]).toMatchObject({ start_sec: 3, end_sec: 4, text: 'Bye' });
  });

  it('rejects malformed subtitles with SubtitleParseError', () => {
    expect(() => parseVtt('not a vtt file')).toThrow(SubtitleParseError);
    expect(() => parseSrt('1\n00:00:00,000 --> 00:00:00,000\nZero length')).toThrow(/ends before it starts/);
    expect(() => parseSrt('1\nnot a timing line\nText')).toThrow(SubtitleParseError);
    expect(() => parseSrt('1\n00:00:00,000 --> 00:61:00,000\nBad minutes')).toThrow(SubtitleParseError);
    expect(() => formatSrtTimestamp(-0.5)).toThrow(SubtitleParseError);
  });

  it('skips empty-text blocks with a warning and auto-detects format', () => {
    const parsed = parseSrt('1\n00:00:00,000 --> 00:00:01,000\n\n\n2\n00:00:01,000 --> 00:00:02,000\nSecond');
    expect(parsed.cues).toEqual([{ start_sec: 1, end_sec: 2, text: 'Second' }]);
    expect(parsed.warnings).toHaveLength(1);
    expect(parseSubtitles('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi').format).toBe('vtt');
    expect(parseSubtitles('00:00:00,000 --> 00:00:01,000\nHi').format).toBe('srt');
  });

  it('strips caption markup for compliance checks', () => {
    expect(stripCaptionMarkup('{\\an8}<i>Bold</i> &amp; <b>bright</b>&nbsp;!')).toBe('Bold & bright !');
    expect(stripCaptionMarkup('<font color="#fff">Hi</font>')).toBe('Hi');
  });

  it('shifts cues without crossing zero and drops empty results', () => {
    const shifted = shiftCues(
      [
        { start_sec: 0, end_sec: 1, text: 'A' },
        { start_sec: 2, end_sec: 4, text: 'B' },
      ],
      -1,
    );
    expect(shifted).toEqual([{ start_sec: 1, end_sec: 3, text: 'B' }]);
    const minShift = shiftCues([{ start_sec: 0, end_sec: 1, text: 'A' }], -1, { minTimeSec: 0, dropEmpty: false });
    expect(minShift[0]).toMatchObject({ start_sec: 0, end_sec: 0.001, text: 'A' });
    const clampedDropped = shiftCues([{ start_sec: 1, end_sec: 2, text: 'A' }], 10, { clampEndSec: 5 });
    expect(clampedDropped).toHaveLength(0);
    const kept = shiftCues([{ start_sec: 1, end_sec: 2, text: 'A' }], 10, { clampEndSec: 5, dropEmpty: false });
    expect(kept[0]!.start_sec).toBe(5);
    expect(kept[0]!.end_sec - kept[0]!.start_sec).toBeCloseTo(0.001, 5);
    expect(() => shiftCues(cues, Number.NaN)).toThrow(SubtitleParseError);
  });

  it('exports styled ASS documents', () => {
    const ass = toAss(cues, { width: 1920, height: 1080, fontFamily: 'Inter', fontSizePx: 54, uppercase: true });
    expect(ass).toContain('[Script Info]');
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('Style: Vizpex,Inter,54,');
    expect(ass).toContain('Dialogue: 0,0:00:00.50,0:00:02.25,Vizpex,,0,0,0,,FIRST CUE');
    expect(ass).toContain('Dialogue: 0,0:00:03.00,0:00:04.13,Vizpex,Host,0,0,0,,HOST: SECOND\\NLINE');
    expect(ass).toContain('&H00FFFFFF');
  });
});

describe('timecode math', () => {
  it('parses integer, decimal and rational frame rates', () => {
    expect(parseFrameRate(30)).toMatchObject({ num: 30, den: 1, nominal: 30, supportsDropFrame: false, dropFrames: 0, ffmpegRate: '30/1' });
    const ntsc = parseFrameRate('29.97');
    expect(ntsc).toMatchObject({ num: 30000, den: 1001, nominal: 30, supportsDropFrame: true, dropFrameDefault: true, dropFrames: 2, ffmpegRate: '30000/1001', label: '29.97' });
    expect(parseFrameRate('30000/1001').fps).toBeCloseTo(29.97, 2);
    expect(parseFrameRate('23.976')).toMatchObject({ num: 24000, den: 1001, nominal: 24, supportsDropFrame: false, dropFrames: 0 });
    expect(parseFrameRate('59.94').dropFrames).toBe(4);
    expect(parseFrameRate('119.88').dropFrames).toBe(8);
    expect(parseFrameRate('29.97ndf')).toMatchObject({ supportsDropFrame: true, dropFrameDefault: false });
    expect(parseFrameRate('12.5')).toMatchObject({ num: 25, den: 2, nominal: 13, fps: 12.5 });
    expect(() => parseFrameRate('0')).toThrow(TimecodeError);
    expect(() => parseFrameRate('abc')).toThrow(TimecodeError);
    expect(() => parseFrameRate('23.976', { dropFrame: true })).toThrow(/Drop-frame/);
  });

  it('converts between frames and seconds accurately at NTSC rates', () => {
    expect(framesToSeconds(30, '29.97')).toBeCloseTo(1.001, 6);
    expect(secondsToFrames(1.001, '29.97')).toBe(30);
    expect(framesToSeconds(86400, '23.976')).toBeCloseTo(3603.6, 6);
    expect(secondsToFrames(3600, '24')).toBe(86400);
    expect(secondsToFrames(0.02, 24, 'floor')).toBe(0);
    expect(secondsToFrames(0.02, 24, 'ceil')).toBe(1);
    expect(() => framesToSeconds(Number.NaN, 30)).toThrow(TimecodeError);
    expect(() => secondsToFrames(Number.NaN, 30)).toThrow(TimecodeError);
  });

  it('formats non-drop and drop-frame timecode', () => {
    expect(formatTimecode(0, '24')).toBe('00:00:00:00');
    expect(formatTimecode(86400, '24')).toBe('01:00:00:00');
    expect(formatTimecode(90061, 25)).toBe('01:00:02:11');
    expect(formatTimecode(1800, '29.97')).toBe('00:01:00;02');
    expect(formatTimecode(1798, '29.97')).toBe('00:00:59;28');
    expect(formatTimecode(107892, '29.97')).toBe('01:00:00;00');
    expect(formatTimecode(1800, '29.97', { dropFrame: false })).toBe('00:01:00:00');
    expect(formatTimecode(3600, '59.94')).toBe('00:01:00;04');
    expect(formatTimecode(86313, '23.976')).toBe('00:59:56:09');
    expect(formatTimecode(86400, '23.976')).toBe('01:00:00:00');
    expect(() => formatTimecode(1.5, 30)).toThrow(TimecodeError);
    expect(() => formatTimecode(-1, 30)).toThrow(TimecodeError);
    expect(() => formatTimecode(1, '23.976', { dropFrame: true })).toThrow(TimecodeError);
  });

  it('parses timecode back to frame numbers and round-trips', () => {
    expect(parseTimecode('00:00:00:00', 30)).toBe(0);
    expect(parseTimecode('01:00:00:00', 24)).toBe(86400);
    expect(parseTimecode('00:08:39:09', 25)).toBe(12984);
    expect(parseTimecode('00:01:00;02', '29.97')).toBe(1800);
    expect(parseTimecode('00:01:00;02', '29.97', { dropFrame: true })).toBe(1800);
    expect(parseTimecode('00:01:00:02', '29.97')).toBe(1802);
    expect(parseTimecode('00:01:00:02', '29.97', { dropFrame: false })).toBe(1802);
    for (const frames of [0, 1, 29, 30, 1798, 1799, 1800, 1801, 1802, 17982, 17983, 107892, 216000]) {
      const tc = formatTimecode(frames, '29.97');
      expect(parseTimecode(tc, '29.97'), tc).toBe(frames);
    }
    expect(() => parseTimecode('00:01:00;00', '29.97')).toThrow(/invalid drop-frame/);
    expect(() => parseTimecode('00:01:00;02', '23.976')).toThrow(TimecodeError);
    expect(() => parseTimecode('garbage', 30)).toThrow(TimecodeError);
    expect(() => parseTimecode('00:00:00:30', 30)).toThrow(TimecodeError);
    expect(() => parseTimecode('00:00:00;00', 30)).toThrow(TimecodeError);
    expect(() => parseTimecode('00:01:00:02', '29.97', { dropFrame: true })).toThrow(/conflicts/);
  });

  it('converts timecode to seconds and back', () => {
    expect(timecodeToSeconds('00:00:01;00', '29.97')).toBeCloseTo((30 * 1001) / 30000, 6);
    expect(timecodeToSeconds('01:00:00:00', '23.976')).toBeCloseTo(3603.6, 6);
    expect(secondsToTimecode(1.001, '29.97')).toBe('00:00:01;00');
    expect(secondsToTimecode(3603.6, '23.976')).toBe('01:00:00:00');
    expect(formatClock(3723.5)).toBe('01:02:03.500');
    expect(formatClock(-1.25, 2)).toBe('-00:00:01.25');
    expect(() => formatClock(Number.POSITIVE_INFINITY)).toThrow(TimecodeError);
  });
});
