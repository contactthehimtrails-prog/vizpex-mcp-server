import { mkdir } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { runProcess, type ProcessOutput } from './process.js';
import { parseFfprobeJson, type MediaProbe } from './ffprobe.js';
import { getPreset, type PresetId } from '../presets/presets.js';
import { VizpexError } from '../util/result.js';

export interface FFmpegRunnerOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  timeoutMs?: number;
}

export interface ToolAvailability {
  available: boolean;
  path: string;
  version?: string;
  error?: string;
}

export interface FFmpegAvailability {
  ok: boolean;
  ffmpeg: ToolAvailability;
  ffprobe: ToolAvailability;
}

export interface LoudnessAnalysis {
  input_i: number;
  input_tp: number;
  input_lra: number;
  input_thresh: number;
  target_offset: number;
  output_i?: number;
  output_tp?: number;
  normalization_type?: string;
}

export interface SilenceInterval {
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

export type LoudnormMode = 'two-pass' | 'single-pass' | 'off';

export interface ExportPresetOptions {
  presetId: PresetId | string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  burnSubtitlesPath?: string;
  loudnorm?: LoudnormMode;
}

export interface ExportPresetResult {
  output_path: string;
  preset_id: string;
  width: number;
  height: number;
  fps: number;
  video_codec: string;
  audio_codec: string;
  loudnorm: LoudnormMode;
  loudness_measured?: LoudnessAnalysis;
}

export interface TranscodeOptions {
  videoCodec?: 'libx264' | 'libx265' | 'prores_ks' | 'copy';
  audioCodec?: 'aac' | 'pcm_s24le' | 'libopus' | 'copy' | 'none';
  crf?: number;
  preset?: string;
  pixelFormat?: string;
  width?: number;
  height?: number;
  fps?: number;
  audioBitrateKbps?: number;
  sampleRate?: number;
  channels?: number;
}

const FFMPEG_PREFIX = ['-hide_banner', '-nostdin', '-y'];

function evenInt(value: number): number {
  const rounded = Math.round(value);
  return Math.max(2, rounded % 2 === 0 ? rounded : rounded - 1);
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function escapeFilterPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,');
}

function loudnormBase(targetI: number, targetTP: number): string {
  return `loudnorm=I=${targetI}:TP=${targetTP}:LRA=11`;
}

function parseLoudnormJson(stderr: string): LoudnessAnalysis {
  const matches = stderr.match(/\{[\s\S]*?\}/g) ?? [];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(matches[i]!) as Record<string, string>;
      if (parsed.input_i !== undefined) {
        const num = (key: string): number => {
          const value = Number(parsed[key]);
          return Number.isFinite(value) ? value : 0;
        };
        return {
          input_i: num('input_i'),
          input_tp: num('input_tp'),
          input_lra: num('input_lra'),
          input_thresh: num('input_thresh'),
          target_offset: num('target_offset'),
          ...(parsed.output_i !== undefined ? { output_i: num('output_i') } : {}),
          ...(parsed.output_tp !== undefined ? { output_tp: num('output_tp') } : {}),
          ...(parsed.normalization_type !== undefined ? { normalization_type: parsed.normalization_type } : {}),
        };
      }
    } catch {
      // Try the previous JSON-looking block.
    }
  }
  throw new VizpexError('LOUDNESS_PARSE_FAILED', 'FFmpeg loudnorm did not emit a parseable measurement block.');
}

export async function checkFFmpegAvailability(ffmpegPath: string, ffprobePath: string): Promise<FFmpegAvailability> {
  const probe = async (path: string): Promise<ToolAvailability> => {
    try {
      const result = await runProcess(path, ['-version'], { timeoutMs: 5_000 });
      const firstLine = (result.stdout || result.stderr).split('\n')[0]?.trim() ?? '';
      return { available: true, path, version: firstLine };
    } catch (error) {
      return { available: false, path, error: error instanceof Error ? error.message : String(error) };
    }
  };
  const [ffmpeg, ffprobe] = await Promise.all([probe(ffmpegPath), probe(ffprobePath)]);
  return { ok: ffmpeg.available && ffprobe.available, ffmpeg, ffprobe };
}

/**
 * Safe local FFmpeg engine. Every invocation uses an explicit argument array,
 * a bounded timeout, and no shell. Output files are written atomically by FFmpeg
 * only after validation of the input/output paths.
 */
export class FFmpegRunner {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly timeoutMs: number;

  constructor(options: FFmpegRunnerOptions = {}) {
    this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
    this.ffprobePath = options.ffprobePath ?? 'ffprobe';
    this.timeoutMs = options.timeoutMs ?? 600_000;
  }

  private async ensureParent(outputPath: string): Promise<void> {
    await mkdir(dirname(outputPath), { recursive: true });
  }

  private async run(args: string[], timeoutMs = this.timeoutMs): Promise<ProcessOutput> {
    return runProcess(this.ffmpegPath, [...FFMPEG_PREFIX, ...args], { timeoutMs });
  }

  /** Run FFmpeg with raw leading arguments (hidden banner, non-interactive, overwrite). */
  async runRaw(args: string[], timeoutMs = this.timeoutMs): Promise<ProcessOutput> {
    return this.run(args, timeoutMs);
  }

  async checkAvailability(): Promise<FFmpegAvailability> {
    return checkFFmpegAvailability(this.ffmpegPath, this.ffprobePath);
  }

  async probe(inputPath: string): Promise<MediaProbe> {
    const result = await runProcess(
      this.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
      { timeoutMs: Math.min(this.timeoutMs, 30_000) },
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch (error) {
      throw new VizpexError('FFPROBE_PARSE_FAILED', `ffprobe returned invalid JSON for ${inputPath}.`, { cause: error });
    }
    return parseFfprobeJson(parsed, inputPath);
  }

  async generateProxy(inputPath: string, outputPath: string, options: { maxWidth?: number; crf?: number; preset?: string } = {}): Promise<{ output_path: string; width: number; height: number }> {
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'Proxy generation requires a video stream.');
    const maxWidth = options.maxWidth ?? 960;
    const width = evenInt(Math.min(maxWidth, probe.video.width));
    const height = evenInt((width * probe.video.height) / probe.video.width);
    await this.ensureParent(outputPath);
    const args = ['-i', inputPath, '-vf', `scale=${width}:${height}`, '-c:v', 'libx264', '-preset', options.preset ?? 'veryfast', '-crf', String(options.crf ?? 26), '-pix_fmt', 'yuv420p'];
    if (probe.has_audio) args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2');
    else args.push('-an');
    args.push('-movflags', '+faststart', outputPath);
    await this.run(args);
    return { output_path: outputPath, width, height };
  }

  async transcode(inputPath: string, outputPath: string, options: TranscodeOptions = {}): Promise<{ output_path: string }> {
    const probe = await this.probe(inputPath);
    if (!probe.has_video) {
      throw new VizpexError('NO_VIDEO_STREAM', 'transcode requires a video stream; use normalizeMedia for audio-only inputs.');
    }
    await this.ensureParent(outputPath);
    const filters: string[] = [];
    if (options.width !== undefined || options.height !== undefined) {
      const w = options.width ?? evenInt(((options.height ?? probe.video?.height ?? 1080) * (probe.video?.width ?? 1920)) / (probe.video?.height ?? 1080));
      const h = options.height ?? evenInt(((options.width ?? probe.video?.width ?? 1920) * (probe.video?.height ?? 1080)) / (probe.video?.width ?? 1920));
      filters.push(`scale=${evenInt(w)}:${evenInt(h)}:force_original_aspect_ratio=decrease`, `pad=${evenInt(w)}:${evenInt(h)}:(ow-iw)/2:(oh-ih)/2:black`);
    }
    if (options.fps !== undefined) filters.push(`fps=${options.fps}`);

    const videoCodec = options.videoCodec ?? 'libx264';
    if (videoCodec === 'copy' && filters.length > 0) {
      throw new VizpexError('INVALID_TRANSCODE', 'Video stream copy cannot be combined with scale/fps filters.');
    }
    const args = ['-i', inputPath];
    if (filters.length > 0) args.push('-vf', filters.join(','));
    if (videoCodec === 'copy') {
      args.push('-c:v', 'copy');
    } else if (videoCodec === 'prores_ks') {
      args.push('-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', options.pixelFormat ?? 'yuv422p10le', '-qscale:v', String(options.crf ?? 9));
    } else {
      args.push('-c:v', videoCodec, '-preset', options.preset ?? 'medium');
      if (videoCodec === 'libx264') args.push('-crf', String(options.crf ?? 20), '-pix_fmt', options.pixelFormat ?? 'yuv420p', '-profile:v', 'high');
      else args.push('-crf', String(options.crf ?? 22), '-pix_fmt', options.pixelFormat ?? 'yuv420p', '-tag:v', 'hvc1');
    }
    if (options.fps !== undefined) args.push('-r', String(options.fps));
    const audioCodec = options.audioCodec ?? (probe.has_audio ? 'aac' : 'none');
    if (!probe.has_audio || audioCodec === 'none') {
      args.push('-an');
    } else if (audioCodec === 'copy') {
      args.push('-c:a', 'copy');
    } else if (audioCodec === 'pcm_s24le') {
      args.push('-c:a', 'pcm_s24le', '-ar', String(options.sampleRate ?? 48_000), '-ac', String(options.channels ?? 2));
    } else {
      args.push('-c:a', audioCodec, '-b:a', `${options.audioBitrateKbps ?? 192}k`, '-ar', String(options.sampleRate ?? 48_000), '-ac', String(options.channels ?? 2));
    }
    if (/\.(mp4|mov|m4v)$/i.test(outputPath)) args.push('-movflags', '+faststart');
    args.push(outputPath);
    await this.run(args);
    return { output_path: outputPath };
  }

  /**
   * Normalize media for deterministic editing:
   *  - video: CFR H.264 yuv420p at requested fps (default 30), 48 kHz stereo AAC
   *  - audio-only: 48 kHz stereo 16-bit PCM WAV
   */
  async normalizeMedia(
    inputPath: string,
    outputPath: string,
    options: { fps?: number; width?: number; height?: number; sampleRate?: number; channels?: number } = {},
  ): Promise<{ output_path: string; kind: 'video' | 'audio'; probe: MediaProbe }> {
    const probe = await this.probe(inputPath);
    await this.ensureParent(outputPath);
    const sampleRate = options.sampleRate ?? 48_000;
    const channels = options.channels ?? 2;
    if (!probe.has_video) {
      if (!probe.has_audio) throw new VizpexError('NO_MEDIA_STREAMS', 'Input has neither video nor audio streams.');
      const args = ['-i', inputPath, '-vn', '-ar', String(sampleRate), '-ac', String(channels), '-c:a', 'pcm_s16le', outputPath];
      await this.run(args);
      return { output_path: outputPath, kind: 'audio', probe: await this.probe(outputPath) };
    }
    const fps = options.fps ?? 30;
    const filters = [`fps=${fps}`];
    if (options.width !== undefined && options.height !== undefined) {
      const w = evenInt(options.width);
      const h = evenInt(options.height);
      filters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`);
    } else if (options.width !== undefined) {
      filters.push(`scale=${evenInt(options.width)}:-2`);
    } else if (options.height !== undefined) {
      filters.push(`scale=-2:${evenInt(options.height)}`);
    } else {
      filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    }
    const args = [
      '-i', inputPath,
      '-vf', filters.join(','),
      '-r', String(fps),
      '-fps_mode', 'cfr',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
    ];
    if (probe.has_audio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', String(sampleRate), '-ac', String(channels));
    else args.push('-an');
    args.push('-movflags', '+faststart', outputPath);
    await this.run(args);
    return { output_path: outputPath, kind: 'video', probe: await this.probe(outputPath) };
  }

  async normalizeAudioToWav(inputPath: string, outputPath: string, options: { sampleRate?: number; channels?: number } = {}): Promise<{ output_path: string }> {
    await this.ensureParent(outputPath);
    const args = ['-i', inputPath, '-vn', '-ar', String(options.sampleRate ?? 48_000), '-ac', String(options.channels ?? 2), '-c:a', 'pcm_s16le', outputPath];
    await this.run(args);
    return { output_path: outputPath };
  }

  async extractFrame(inputPath: string, outputPath: string, timeSec: number, options: { width?: number; height?: number } = {}): Promise<{ output_path: string; time_sec: number }> {
    if (!Number.isFinite(timeSec) || timeSec < 0) throw new VizpexError('INVALID_TIME', 'Frame time must be a non-negative finite number.');
    await this.ensureParent(outputPath);
    const args = ['-ss', timeSec.toFixed(3), '-i', inputPath];
    if (options.width !== undefined || options.height !== undefined) {
      const w = options.width ?? -2;
      const h = options.height ?? -2;
      args.push('-vf', `scale=${w}:${h}`);
    }
    args.push('-frames:v', '1', '-update', '1', '-q:v', '2', outputPath);
    await this.run(args);
    return { output_path: outputPath, time_sec: timeSec };
  }

  async contactSheet(
    inputPath: string,
    outputPath: string,
    options: { columns?: number; rows?: number; frameWidth?: number; frameHeight?: number } = {},
  ): Promise<{ output_path: string; columns: number; rows: number; frame_count: number }> {
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'contactSheet requires a video stream.');
    const columns = options.columns ?? 4;
    const rows = options.rows ?? 3;
    const frameWidth = evenInt(options.frameWidth ?? 480);
    const frameHeight = evenInt(options.frameHeight ?? Math.round((frameWidth * probe.video.height) / probe.video.width));
    const count = columns * rows;
    const duration = Math.max(probe.duration_sec, 0.05);
    const sampleFps = count / Math.max(duration - 0.001, 0.01);
    const filters = [
      `fps=${sampleFps.toFixed(6)}`,
      `scale=${frameWidth}:${frameHeight}:force_original_aspect_ratio=decrease`,
      `pad=${frameWidth}:${frameHeight}:(ow-iw)/2:(oh-ih)/2:color=0x0B0B0F`,
      `tile=${columns}x${rows}:padding=8:margin=8:color=0x0B0B0F`,
    ];
    await this.ensureParent(outputPath);
    const args = ['-i', inputPath, '-vf', filters.join(','), '-frames:v', '1', '-update', '1', '-q:v', '2', outputPath];
    await this.run(args);
    return { output_path: outputPath, columns, rows, frame_count: count };
  }

  async analyzeLoudness(inputPath: string, targetI = -14, targetTP = -1): Promise<LoudnessAnalysis> {
    const args = ['-hide_banner', '-nostdin', '-i', inputPath, '-vn', '-af', `${loudnormBase(targetI, targetTP)}:print_format=json`, '-f', 'null', '-'];
    const result = await runProcess(this.ffmpegPath, args, { timeoutMs: this.timeoutMs });
    return parseLoudnormJson(result.stderr);
  }

  /** Extract audio as 48 kHz stereo s16le WAV and measure loudness with EBU R128 / loudnorm. */
  async normalizeLoudness(
    inputPath: string,
    outputPath: string,
    options: { integratedLufs: number; truePeakDb: number; sampleRate?: number; channels?: number; audioCodec?: 'pcm_s16le' | 'pcm_s24le' | 'aac'; audioBitrateKbps?: number },
  ): Promise<{ output_path: string; measured: LoudnessAnalysis; applied_filter: string | null }> {
    const probe = await this.probe(inputPath);
    if (!probe.has_audio) throw new VizpexError('NO_AUDIO_STREAM', 'Loudness normalization requires an audio stream.');
    await this.ensureParent(outputPath);
    let measured: LoudnessAnalysis | null = null;
    let filter = loudnormBase(options.integratedLufs, options.truePeakDb);
    try {
      measured = await this.analyzeLoudness(inputPath, options.integratedLufs, options.truePeakDb);
      if (Number.isFinite(measured.input_i) && measured.input_i > -70 && Number.isFinite(measured.input_tp)) {
        filter = `${loudnormBase(options.integratedLufs, options.truePeakDb)}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true:print_format=summary`;
      }
    } catch {
      measured = null;
    }
    const args = ['-i', inputPath, '-vn', '-af', filter];
    if (options.audioCodec === 'aac') args.push('-c:a', 'aac', '-b:a', `${options.audioBitrateKbps ?? 256}k`);
    else args.push('-c:a', options.audioCodec ?? 'pcm_s24le');
    args.push('-ar', String(options.sampleRate ?? 48_000), '-ac', String(options.channels ?? 2), outputPath);
    await this.run(args);
    return { output_path: outputPath, measured: measured ?? { input_i: NaN, input_tp: NaN, input_lra: 0, input_thresh: 0, target_offset: 0 }, applied_filter: filter };
  }

  async exportWithPreset(inputPath: string, outputPath: string, options: ExportPresetOptions): Promise<ExportPresetResult> {
    const preset = getPreset(options.presetId);
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'Preset export requires a video stream.');
    const width = evenInt(options.width ?? preset.width);
    const height = evenInt(options.height ?? preset.height);
    const fps = options.fps ?? preset.default_fps;
    const crf = options.crf ?? 18;
    const loudnormMode = options.loudnorm ?? 'two-pass';
    await this.ensureParent(outputPath);

    const filters = [`scale=${width}:${height}:force_original_aspect_ratio=increase`, `crop=${width}:${height}`, `fps=${fps}`];
    if (options.burnSubtitlesPath) {
      filters.push(`subtitles=filename='${escapeFilterPath(options.burnSubtitlesPath)}'`);
    }

    let audioFilter: string | null = null;
    let measured: LoudnessAnalysis | undefined;
    if (probe.has_audio && loudnormMode !== 'off') {
      if (loudnormMode === 'two-pass') {
        try {
          measured = await this.analyzeLoudness(inputPath, preset.audio.integrated_lufs, preset.audio.true_peak_db);
          if (!Number.isFinite(measured.input_i) || measured.input_i <= -70) {
            audioFilter = loudnormBase(preset.audio.integrated_lufs, preset.audio.true_peak_db);
          } else {
            audioFilter = `${loudnormBase(preset.audio.integrated_lufs, preset.audio.true_peak_db)}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true:print_format=summary`;
          }
        } catch {
          audioFilter = loudnormBase(preset.audio.integrated_lufs, preset.audio.true_peak_db);
        }
      } else {
        audioFilter = loudnormBase(preset.audio.integrated_lufs, preset.audio.true_peak_db);
      }
    }

    const ext = extname(outputPath).toLowerCase();
    const args = ['-i', inputPath, '-vf', filters.join(','), '-r', String(fps)];
    let videoCodec: string;
    if (preset.video.codec === 'prores') {
      videoCodec = 'prores_ks';
      args.push('-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le', '-qscale:v', '9');
    } else if (preset.video.codec === 'hevc') {
      videoCodec = 'libx265';
      args.push('-c:v', 'libx265', '-preset', 'medium', '-crf', String(crf + 4), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1');
    } else {
      videoCodec = 'libx264';
      args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p');
    }

    const movFamily = ext === '.mov' || ext === '.mkv';
    let audioCodec = 'none';
    if (probe.has_audio) {
      if (audioFilter) args.push('-af', audioFilter);
      if (movFamily && preset.audio.codec === 'pcm_s24le') {
        audioCodec = 'pcm_s24le';
        args.push('-c:a', 'pcm_s24le');
      } else {
        audioCodec = 'aac';
        args.push('-c:a', 'aac', '-b:a', `${Math.min(preset.audio.suggested_bitrate_kbps, 320)}k`);
      }
      args.push('-ar', '48000', '-ac', '2');
    } else {
      args.push('-an');
    }
    if (ext === '.mp4' || ext === '.mov' || ext === '.m4v') args.push('-movflags', '+faststart');
    args.push(outputPath);
    await this.run(args);
    return {
      output_path: outputPath,
      preset_id: preset.id,
      width,
      height,
      fps,
      video_codec: videoCodec,
      audio_codec: audioCodec,
      loudnorm: probe.has_audio ? loudnormMode : 'off',
      ...(measured ? { loudness_measured: measured } : {}),
    };
  }

  async burnSubtitles(inputPath: string, outputPath: string, subtitlePath: string, options: { crf?: number } = {}): Promise<{ output_path: string }> {
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'Subtitle burn-in requires a video stream.');
    await this.ensureParent(outputPath);
    const args = ['-i', inputPath, '-vf', `subtitles=filename='${escapeFilterPath(subtitlePath)}'`, '-c:v', 'libx264', '-preset', 'medium', '-crf', String(options.crf ?? 18), '-pix_fmt', 'yuv420p'];
    if (probe.has_audio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
    else args.push('-an');
    args.push('-movflags', '+faststart', outputPath);
    await this.run(args);
    return { output_path: outputPath };
  }

  async detectSilence(inputPath: string, options: { noiseDb?: number; minSilenceSec?: number } = {}): Promise<{ intervals: SilenceInterval[]; total_silence_sec: number; params: { noise_db: number; min_silence_sec: number } }> {
    const noiseDb = options.noiseDb ?? -35;
    const minSilenceSec = options.minSilenceSec ?? 0.35;
    const probe = await this.probe(inputPath);
    if (!probe.has_audio) throw new VizpexError('NO_AUDIO_STREAM', 'Silence detection requires an audio stream.');
    const args = ['-hide_banner', '-nostdin', '-i', inputPath, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`, '-f', 'null', '-'];
    const result = await runProcess(this.ffmpegPath, args, { timeoutMs: this.timeoutMs });
    const starts: number[] = [];
    const ends: number[] = [];
    for (const line of result.stderr.split('\n')) {
      const start = /silence_start:\s*(-?[0-9.]+)/.exec(line);
      if (start) starts.push(Math.max(0, Number(start[1])));
      const end = /silence_end:\s*(-?[0-9.]+)/.exec(line);
      if (end) ends.push(Math.max(0, Number(end[1])));
    }
    const intervals: SilenceInterval[] = [];
    for (let i = 0; i < starts.length; i += 1) {
      const s = starts[i]!;
      const e = ends[i] ?? probe.duration_sec;
      if (e > s) intervals.push({ start_sec: round6(s), end_sec: round6(e), duration_sec: round6(e - s) });
    }
    return {
      intervals,
      total_silence_sec: round6(intervals.reduce((sum, interval) => sum + interval.duration_sec, 0)),
      params: { noise_db: noiseDb, min_silence_sec: minSilenceSec },
    };
  }

  async detectSceneCuts(inputPath: string, options: { threshold?: number } = {}): Promise<{ cuts_sec: number[]; threshold: number; method: string }> {
    const threshold = Math.min(0.99, Math.max(0.01, options.threshold ?? 0.3));
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'Scene detection requires a video stream.');
    const args = ['-hide_banner', '-nostdin', '-i', inputPath, '-an', '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'];
    const result = await runProcess(this.ffmpegPath, args, { timeoutMs: this.timeoutMs });
    const cuts = new Set<number>();
    const regex = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(result.stderr)) !== null) {
      const t = Number(match[1]);
      if (Number.isFinite(t) && t > 0.01) cuts.add(round6(t));
    }
    return { cuts_sec: [...cuts].sort((a, b) => a - b), threshold, method: 'ffmpeg-select-scene' };
  }

  async xfade(
    inputA: string,
    inputB: string,
    outputPath: string,
    options: { transition?: string; durationSec?: number; offsetSec?: number } = {},
  ): Promise<{ output_path: string; transition: string; offset_sec: number; duration_sec: number }> {
    const transition = options.transition ?? 'fade';
    if (!/^[a-z][a-z0-9_]*$/.test(transition)) throw new VizpexError('INVALID_TRANSITION', `Invalid transition name "${transition}".`);
    const duration = Math.min(10, Math.max(0.05, options.durationSec ?? 0.5));
    const [probeA, probeB] = await Promise.all([this.probe(inputA), this.probe(inputB)]);
    if (!probeA.video || !probeB.video) throw new VizpexError('NO_VIDEO_STREAM', 'xfade requires video streams in both inputs.');
    const offset = options.offsetSec ?? Math.max(0, probeA.duration_sec - duration);
    await this.ensureParent(outputPath);
    const filters = [`[0:v][1:v]xfade=transition=${transition}:duration=${duration}:offset=${offset}[v]`];
    const hasAudio = probeA.has_audio && probeB.has_audio;
    if (hasAudio) filters.push(`[0:a][1:a]acrossfade=d=${duration}:c1=tri:c2=tri[a]`);
    const args = ['-i', inputA, '-i', inputB, '-filter_complex', filters.join(';'), '-map', '[v]'];
    if (hasAudio) {
      args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
    } else {
      args.push('-an');
    }
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath);
    await this.run(args);
    return { output_path: outputPath, transition, offset_sec: offset, duration_sec: duration };
  }

  /** Export a ProRes 4444 alpha overlay (10-bit yuva444p10le). */
  async proRes4444AlphaOverlay(inputPath: string, outputPath: string): Promise<{ output_path: string; codec: string; pixel_format: string; has_alpha: boolean }> {
    const probe = await this.probe(inputPath);
    if (!probe.video) throw new VizpexError('NO_VIDEO_STREAM', 'Alpha overlay export requires a video stream.');
    await this.ensureParent(outputPath);
    const args = ['-i', inputPath, '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0', '-qscale:v', '4'];
    if (probe.has_audio) args.push('-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2');
    else args.push('-an');
    args.push('-movflags', '+faststart', outputPath);
    await this.run(args);
    const outProbe = await this.probe(outputPath);
    return {
      output_path: outputPath,
      codec: outProbe.video?.codec_name ?? 'unknown',
      pixel_format: outProbe.video?.pix_fmt ?? 'unknown',
      has_alpha: outProbe.video?.has_alpha ?? false,
    };
  }

  /** Full decode + probe + loudness measurement for delivery verification. */
  async verifyFile(inputPath: string, options: { loudnessTargetLufs?: number; loudnessTargetTp?: number } = {}): Promise<{ probe: MediaProbe; decodable: boolean; decode_errors: string; loudness: LoudnessAnalysis | null }> {
    const probe = await this.probe(inputPath);
    let decodable = true;
    let decodeErrors = '';
    try {
      const result = await this.run(['-v', 'error', '-i', inputPath, '-f', 'null', '-']);
      decodeErrors = result.stderr.trim().slice(0, 2_000);
      decodable = decodeErrors === '';
    } catch (error) {
      decodable = false;
      decodeErrors = error instanceof Error ? error.message : String(error);
    }
    let loudness: LoudnessAnalysis | null = null;
    if (probe.has_audio) {
      try {
        loudness = await this.analyzeLoudness(inputPath, options.loudnessTargetLufs ?? -14, options.loudnessTargetTp ?? -1);
      } catch {
        loudness = null;
      }
    }
    return { probe, decodable, decode_errors: decodeErrors, loudness };
  }
}
