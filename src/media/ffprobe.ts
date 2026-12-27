export interface VideoStreamInfo {
  codec_name: string;
  codec_long_name?: string;
  profile?: string;
  width: number;
  height: number;
  pix_fmt: string;
  r_frame_rate: string;
  avg_frame_rate: string;
  fps: number;
  vfr: boolean;
  nb_frames: number | null;
  bit_rate: number | null;
  has_alpha: boolean;
  color_space?: string;
  field_order?: string;
}

export interface AudioStreamInfo {
  codec_name: string;
  codec_long_name?: string;
  sample_rate: number;
  channels: number;
  channel_layout?: string;
  bit_rate: number | null;
}

export interface MediaProbe {
  path: string;
  format_name: string;
  format_long_name?: string;
  duration_sec: number;
  size_bytes: number;
  bit_rate: number | null;
  has_video: boolean;
  has_audio: boolean;
  video: VideoStreamInfo | null;
  audio: AudioStreamInfo | null;
  tags: Record<string, string>;
}

const ALPHA_PIX_FMT = /^(yuva|rgba|bgra|argb|abgr|ya[0-9]|ayuv|gbrap|premultiplied)/i;

export function parseRational(value: string | undefined): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '0/0') return 0;
  const slash = trimmed.indexOf('/');
  if (slash < 0) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 0;
  }
  const num = Number(trimmed.slice(0, slash));
  const den = Number(trimmed.slice(slash + 1));
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return 0;
  return num / den;
}

interface RawStream {
  codec_type?: string;
  codec_name?: string;
  codec_long_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  nb_frames?: string;
  bit_rate?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  color_space?: string;
  field_order?: string;
}

interface RawProbe {
  streams?: RawStream[];
  format?: {
    format_name?: string;
    format_long_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
    tags?: Record<string, string>;
  };
}

export function parseFfprobeJson(raw: unknown, path = ''): MediaProbe {
  const data = (raw ?? {}) as RawProbe;
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && !(s as { disposition?: { attached_pic?: number } }).disposition?.attached_pic);
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const format = data.format ?? {};
  const formatDuration = Number(format.duration);
  const streamDurations = streams.map((s) => Number((s as { duration?: string }).duration)).filter((n) => Number.isFinite(n) && n > 0);
  const duration = Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : Math.max(0, ...streamDurations);

  let video: VideoStreamInfo | null = null;
  if (videoStream) {
    const rRate = parseRational(videoStream.r_frame_rate);
    const avgRate = parseRational(videoStream.avg_frame_rate);
    const fps = avgRate > 0 ? avgRate : rRate;
    const vfr = rRate > 0 && avgRate > 0 && Math.abs(avgRate - rRate) / Math.max(avgRate, rRate) > 0.005;
    const pixFmt = videoStream.pix_fmt ?? 'unknown';
    video = {
      codec_name: videoStream.codec_name ?? 'unknown',
      ...(videoStream.codec_long_name ? { codec_long_name: videoStream.codec_long_name } : {}),
      ...(videoStream.profile ? { profile: videoStream.profile } : {}),
      width: Number(videoStream.width ?? 0),
      height: Number(videoStream.height ?? 0),
      pix_fmt: pixFmt,
      r_frame_rate: videoStream.r_frame_rate ?? '0/0',
      avg_frame_rate: videoStream.avg_frame_rate ?? '0/0',
      fps: Number(fps.toFixed(6)),
      vfr,
      nb_frames: videoStream.nb_frames && Number.isFinite(Number(videoStream.nb_frames)) ? Number(videoStream.nb_frames) : null,
      bit_rate: videoStream.bit_rate && Number.isFinite(Number(videoStream.bit_rate)) ? Number(videoStream.bit_rate) : null,
      has_alpha: ALPHA_PIX_FMT.test(pixFmt),
      ...(videoStream.color_space ? { color_space: videoStream.color_space } : {}),
      ...(videoStream.field_order ? { field_order: videoStream.field_order } : {}),
    };
  }

  let audio: AudioStreamInfo | null = null;
  if (audioStream) {
    audio = {
      codec_name: audioStream.codec_name ?? 'unknown',
      ...(audioStream.codec_long_name ? { codec_long_name: audioStream.codec_long_name } : {}),
      sample_rate: Number(audioStream.sample_rate ?? 0),
      channels: Number(audioStream.channels ?? 0),
      ...(audioStream.channel_layout ? { channel_layout: audioStream.channel_layout } : {}),
      bit_rate: audioStream.bit_rate && Number.isFinite(Number(audioStream.bit_rate)) ? Number(audioStream.bit_rate) : null,
    };
  }

  return {
    path,
    format_name: format.format_name ?? 'unknown',
    ...(format.format_long_name ? { format_long_name: format.format_long_name } : {}),
    duration_sec: Number(duration.toFixed(6)),
    size_bytes: Number(format.size ?? 0),
    bit_rate: format.bit_rate && Number.isFinite(Number(format.bit_rate)) ? Number(format.bit_rate) : null,
    has_video: video !== null,
    has_audio: audio !== null,
    video,
    audio,
    tags: format.tags ?? {},
  };
}

export function orientationOf(probe: Pick<MediaProbe, 'video'> | null | undefined): 'portrait' | 'landscape' | 'square' | 'none' {
  const v = probe?.video;
  if (!v || !v.width || !v.height) return 'none';
  if (v.width === v.height) return 'square';
  return v.height > v.width ? 'portrait' : 'landscape';
}
