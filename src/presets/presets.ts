export const PRESET_IDS = [
  'social.reels_tiktok_shorts',
  'social.youtube_landscape',
  'social.square_feed',
  'broadcast.netflix',
  'broadcast.bbc',
  'access.dcmp',
] as const;

export type PresetId = (typeof PRESET_IDS)[number];

export interface SafeAreaSpec {
  /** Percentage of frame height that must stay clear at the top. */
  top_pct: number;
  /** Percentage of frame height that must stay clear at the bottom. */
  bottom_pct: number;
  /** Percentage of frame width that must stay clear on the left. */
  left_pct: number;
  /** Percentage of frame width that must stay clear on the right. */
  right_pct: number;
  /** 90% action-safe rule expressed as a symmetric margin, when applicable. */
  title_safe_pct?: number;
  notes: string;
}

export interface AudioTargetSpec {
  integrated_lufs: number;
  true_peak_db: number;
  tolerance_lu: number;
  standard: string;
}

export interface CaptionRules {
  max_cps: number;
  min_wpm?: number;
  max_wpm?: number;
  target_wpm?: number;
  max_lines: number;
  max_chars_per_line: number;
  max_words_per_cue?: number;
  max_words_per_line?: number;
  min_duration_sec: number;
  max_duration_sec: number;
  min_gap_sec: number;
  require_speaker_ids?: boolean;
  require_non_speech_descriptions?: boolean;
  notes: string;
}

export interface DeliveryPreset {
  id: PresetId;
  label: string;
  platform: string;
  aspect_ratio: string;
  width: number;
  height: number;
  resolution_options: string[];
  fps_options: number[];
  default_fps: number;
  video: {
    codec: 'h264' | 'hevc' | 'prores';
    pixel_format: 'yuv420p' | 'yuv422p10le' | 'yuva444p10le';
    container: 'mp4' | 'mov';
    color_space: string;
    suggested_bitrate_mbps: number;
  };
  audio: AudioTargetSpec & {
    codec: 'aac' | 'pcm_s24le';
    sample_rate: number;
    channels: number;
    suggested_bitrate_kbps: number;
  };
  safe_area: SafeAreaSpec;
  captions: CaptionRules;
  caption_sidecar_formats: Array<'srt' | 'vtt' | 'ass'>;
  burn_in_captions: boolean;
  notes: string[];
}

const PRESETS: Record<PresetId, DeliveryPreset> = {
  'social.reels_tiktok_shorts': {
    id: 'social.reels_tiktok_shorts',
    label: 'Reels / TikTok / Shorts',
    platform: 'Vertical short-form social',
    aspect_ratio: '9:16',
    width: 1080,
    height: 1920,
    resolution_options: ['1080x1920'],
    fps_options: [30, 60],
    default_fps: 30,
    video: { codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709', suggested_bitrate_mbps: 12 },
    audio: {
      integrated_lufs: -14,
      true_peak_db: -1,
      tolerance_lu: 1,
      standard: 'Streaming loudness (-14 LUFS, -1 dBTP)',
      codec: 'aac',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 256,
    },
    safe_area: {
      top_pct: 14,
      bottom_pct: 22,
      left_pct: 0,
      right_pct: 15,
      notes: 'Keep text, captions and calls to action clear of the top 14%, bottom 22% and right 15% app UI zones.',
    },
    captions: {
      max_cps: 35,
      max_lines: 1,
      max_chars_per_line: 24,
      max_words_per_line: 3,
      max_words_per_cue: 3,
      min_duration_sec: 0.2,
      max_duration_sec: 2.5,
      min_gap_sec: 0,
      notes: 'Bold kinetic word-by-word captions, 1–3 words per line, centered inside the safe zone.',
    },
    caption_sidecar_formats: ['srt'],
    burn_in_captions: true,
    notes: ['Primary hook must land in the first 1.5 seconds.', 'Keep kinetic captions inside the 9:16 safe zone.'],
  },

  'social.youtube_landscape': {
    id: 'social.youtube_landscape',
    label: 'YouTube Landscape',
    platform: 'Horizontal social video',
    aspect_ratio: '16:9',
    width: 1920,
    height: 1080,
    resolution_options: ['1920x1080', '3840x2160'],
    fps_options: [24, 30, 60],
    default_fps: 30,
    video: { codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709', suggested_bitrate_mbps: 16 },
    audio: {
      integrated_lufs: -14,
      true_peak_db: -1,
      tolerance_lu: 1,
      standard: 'Streaming loudness (-14 LUFS, -1 dBTP)',
      codec: 'aac',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 320,
    },
    safe_area: {
      top_pct: 5,
      bottom_pct: 5,
      left_pct: 5,
      right_pct: 5,
      title_safe_pct: 90,
      notes: '90% title-safe area (5% margin on every edge).',
    },
    captions: {
      max_cps: 20,
      max_lines: 2,
      max_chars_per_line: 42,
      min_duration_sec: 0.5,
      max_duration_sec: 7,
      min_gap_sec: 0,
      notes: 'Readable 2-line captions at up to 20 characters per second; ship SRT/VTT sidecars alongside the MP4.',
    },
    caption_sidecar_formats: ['srt', 'vtt'],
    burn_in_captions: false,
    notes: ['Deliver optional SRT/VTT sidecars for platform upload.'],
  },

  'social.square_feed': {
    id: 'social.square_feed',
    label: 'Square Feed',
    platform: 'Square social feed',
    aspect_ratio: '1:1',
    width: 1080,
    height: 1080,
    resolution_options: ['1080x1080'],
    fps_options: [30],
    default_fps: 30,
    video: { codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709', suggested_bitrate_mbps: 10 },
    audio: {
      integrated_lufs: -14,
      true_peak_db: -1,
      tolerance_lu: 1,
      standard: 'Streaming loudness (-14 LUFS, -1 dBTP)',
      codec: 'aac',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 256,
    },
    safe_area: {
      top_pct: 5,
      bottom_pct: 5,
      left_pct: 5,
      right_pct: 5,
      title_safe_pct: 90,
      notes: 'Centered action-safe composition with a 5% margin.',
    },
    captions: {
      max_cps: 20,
      max_lines: 2,
      max_chars_per_line: 32,
      max_words_per_cue: 8,
      min_duration_sec: 0.5,
      max_duration_sec: 6,
      min_gap_sec: 0,
      notes: 'Centered burned-in captions, 2 lines maximum.',
    },
    caption_sidecar_formats: ['srt'],
    burn_in_captions: true,
    notes: ['Center the main subject and action for feed crops.'],
  },

  'broadcast.netflix': {
    id: 'broadcast.netflix',
    label: 'Netflix Broadcast Delivery',
    platform: 'Streaming broadcast (Netflix-style TTSG)',
    aspect_ratio: '16:9',
    width: 3840,
    height: 2160,
    resolution_options: ['3840x2160', '1920x1080'],
    fps_options: [23.976, 24, 25, 29.97, 30],
    default_fps: 24,
    video: { codec: 'prores', pixel_format: 'yuv422p10le', container: 'mov', color_space: 'bt709', suggested_bitrate_mbps: 220 },
    audio: {
      integrated_lufs: -27,
      true_peak_db: -2,
      tolerance_lu: 2,
      standard: 'Netflix TTSG loudness (-27 LKFS ±2 LU, -2 dBTP)',
      codec: 'pcm_s24le',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 1536,
    },
    safe_area: {
      top_pct: 5,
      bottom_pct: 5,
      left_pct: 5,
      right_pct: 5,
      title_safe_pct: 90,
      notes: 'Text and titles inside the central 90% title-safe area.',
    },
    captions: {
      max_cps: 20,
      max_lines: 2,
      max_chars_per_line: 42,
      min_duration_sec: 0.833,
      max_duration_sec: 7,
      min_gap_sec: 0.083,
      notes: 'Adult reading speed max 20 CPS (17 CPS for kids content), 2 lines, 42 characters per line, max 7 s per subtitle, gaps across shot changes.',
    },
    caption_sidecar_formats: ['srt', 'vtt', 'ass'],
    burn_in_captions: false,
    notes: [
      'Use 17 CPS for kids-and-family titles (set rule override in the compliance check).',
      'Avoid bridging subtitles across shot changes; keep at least a 2-frame gap.',
      'Deliver timed text as a sidecar file, not burned in.',
    ],
  },

  'broadcast.bbc': {
    id: 'broadcast.bbc',
    label: 'BBC Broadcast Delivery',
    platform: 'Broadcast television (EBU R128 / BBC subtitle guidelines)',
    aspect_ratio: '16:9',
    width: 1920,
    height: 1080,
    resolution_options: ['1920x1080'],
    fps_options: [25, 30],
    default_fps: 25,
    video: { codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709', suggested_bitrate_mbps: 50 },
    audio: {
      integrated_lufs: -23,
      true_peak_db: -1,
      tolerance_lu: 0.5,
      standard: 'EBU R128 (-23 LUFS, -1 dBTP)',
      codec: 'pcm_s24le',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 1536,
    },
    safe_area: {
      top_pct: 5,
      bottom_pct: 5,
      left_pct: 5,
      right_pct: 5,
      title_safe_pct: 90,
      notes: '90% title-safe area; broadcast captions use the standard boxed sans-serif style.',
    },
    captions: {
      max_cps: 17,
      min_wpm: 160,
      max_wpm: 180,
      target_wpm: 170,
      max_lines: 2,
      max_chars_per_line: 37,
      min_duration_sec: 0.8,
      max_duration_sec: 7,
      min_gap_sec: 0.08,
      notes: '160–180 words per minute, up to 2 lines of 37 characters, color-safe contrast, and gaps between cues.',
    },
    caption_sidecar_formats: ['srt', 'vtt', 'ass'],
    burn_in_captions: false,
    notes: ['Use high-contrast text and background; avoid relying on color alone.', 'Maintain 160–180 WPM subtitle reading speed.'],
  },

  'access.dcmp': {
    id: 'access.dcmp',
    label: 'DCMP Accessible Delivery',
    platform: 'Accessibility delivery (DCMP Captioning Key)',
    aspect_ratio: '16:9 or 9:16',
    width: 1920,
    height: 1080,
    resolution_options: ['1920x1080', '1080x1920'],
    fps_options: [23.976, 24, 25, 29.97, 30],
    default_fps: 30,
    video: { codec: 'h264', pixel_format: 'yuv420p', container: 'mp4', color_space: 'bt709', suggested_bitrate_mbps: 16 },
    audio: {
      integrated_lufs: -23,
      true_peak_db: -2,
      tolerance_lu: 2,
      standard: 'Broadcast reference (-23 LUFS, -2 dBTP)',
      codec: 'aac',
      sample_rate: 48_000,
      channels: 2,
      suggested_bitrate_kbps: 320,
    },
    safe_area: {
      top_pct: 5,
      bottom_pct: 5,
      left_pct: 5,
      right_pct: 5,
      title_safe_pct: 90,
      notes: 'Keep captions and described on-screen text inside the 90% title-safe area.',
    },
    captions: {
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
      notes: '160 WPM reading speed, up to 3 lines of 32 characters, speaker IDs (e.g. "HOST:") and bracketed non-speech descriptions ([door creaks]).',
    },
    caption_sidecar_formats: ['srt', 'vtt', 'ass'],
    burn_in_captions: false,
    notes: ['Identify speakers consistently and describe meaningful non-speech audio in square brackets.'],
  },
};

export function isPresetId(value: string): value is PresetId {
  return (PRESET_IDS as readonly string[]).includes(value);
}

export function resolvePresetId(value: string | undefined): PresetId {
  if (!value) return 'social.reels_tiktok_shorts';
  const lower = value.trim().toLowerCase();
  if ((PRESET_IDS as readonly string[]).includes(lower)) return lower as PresetId;
  const underscored = lower.replace(/[\s.-]+/g, '_');
  if ((PRESET_IDS as readonly string[]).includes(underscored)) return underscored as PresetId;
  const normalized = lower.replace(/_/g, '.').replace(/[\s-]+/g, '.');
  const aliases: Record<string, PresetId> = {
    'social.reels': 'social.reels_tiktok_shorts',
    'social.reels.tiktok.shorts': 'social.reels_tiktok_shorts',
    'reels.tiktok.shorts': 'social.reels_tiktok_shorts',
    reels: 'social.reels_tiktok_shorts',
    tiktok: 'social.reels_tiktok_shorts',
    shorts: 'social.reels_tiktok_shorts',
    vertical: 'social.reels_tiktok_shorts',
    'social.youtube': 'social.youtube_landscape',
    'social.youtube.landscape': 'social.youtube_landscape',
    'youtube.landscape': 'social.youtube_landscape',
    youtube: 'social.youtube_landscape',
    landscape: 'social.youtube_landscape',
    'social.square': 'social.square_feed',
    'social.square.feed': 'social.square_feed',
    'square.feed': 'social.square_feed',
    square: 'social.square_feed',
    'broadcast.netflix': 'broadcast.netflix',
    netflix: 'broadcast.netflix',
    'broadcast.bbc': 'broadcast.bbc',
    bbc: 'broadcast.bbc',
    'access.dcmp': 'access.dcmp',
    dcmp: 'access.dcmp',
    accessible: 'access.dcmp',
  };
  const hyphenated = lower.replace(/[\s_]+/g, '-');
  const resolved = aliases[normalized] ?? aliases[underscored] ?? aliases[hyphenated] ?? normalized;
  if (!isPresetId(resolved)) {
    throw new Error(`Unknown delivery preset "${value}". Valid presets: ${PRESET_IDS.join(', ')}.`);
  }
  return resolved;
}

export function getPreset(presetId: string): DeliveryPreset {
  return PRESETS[resolvePresetId(presetId)];
}

export function listPresets(): DeliveryPreset[] {
  return PRESET_IDS.map((id) => PRESETS[id]);
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Safe rectangle in normalized top-left origin coordinates. */
export function safeRectForPreset(preset: DeliveryPreset): NormalizedRect {
  const { top_pct, bottom_pct, left_pct, right_pct } = preset.safe_area;
  return {
    x: left_pct / 100,
    y: top_pct / 100,
    width: (100 - left_pct - right_pct) / 100,
    height: (100 - top_pct - bottom_pct) / 100,
  };
}

export function safeRectPixels(preset: DeliveryPreset): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
  const rect = safeRectForPreset(preset);
  const left = Math.round(rect.x * preset.width);
  const top = Math.round(rect.y * preset.height);
  const width = Math.round(rect.width * preset.width);
  const height = Math.round(rect.height * preset.height);
  return { left, top, right: preset.width - left - width, bottom: preset.height - top - height, width, height };
}

export function isRectInsideSafeArea(bounds: NormalizedRect, preset: DeliveryPreset, tolerance = 1e-4): boolean {
  const safe = safeRectForPreset(preset);
  return (
    bounds.x >= safe.x - tolerance &&
    bounds.y >= safe.y - tolerance &&
    bounds.x + bounds.width <= safe.x + safe.width + tolerance &&
    bounds.y + bounds.height <= safe.y + safe.height + tolerance
  );
}
