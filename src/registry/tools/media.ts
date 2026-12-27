import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { EditorPatch } from '../../adapter/types.js';
import { checkLoudness } from '../../presets/compliance.js';
import { getPreset, PRESET_IDS } from '../../presets/presets.js';
import { XFADE_TRANSITIONS } from '../matrices.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const INPUT = s.str('Local path of the input media file.', { minLength: 1 });
const OUTPUT = s.str('Local path of the output file (parent directories are created).', { minLength: 1 });
const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });

const mediaTools: ToolDefinition[] = [
  tool('vizpex.media.probe', {
    title: 'Probe media file',
    summary: 'Run ffprobe on a local file and return container, duration, bit rate, video stream info, audio stream info and tags.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.inspect',
    tags: ['media', 'ffprobe', 'probe', 'metadata', 'video', 'audio', 'inspect'],
    input_schema: obj({ input_path: INPUT }, ['input_path']),
    handler: async (args, ctx) => ({ ok: true, probe: await ctx.ffmpeg.probe(args.input_path) }),
  }),

  tool('vizpex.media.check_paths', {
    title: 'Check timeline media paths exist',
    summary: 'Verify that every clip with a local media path on the timeline points to a file that exists on disk. URLs are reported separately as non-local.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.inspect',
    tags: ['media', 'offline', 'missing', 'paths', 'relink', 'inspect'],
    input_schema: obj({ sequence_id: s.str('Optional sequence filter (defaults to every sequence).') }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const sequences = args.sequence_id ? graph.sequences.filter((seq) => seq.id === args.sequence_id) : graph.sequences;
      if (args.sequence_id && sequences.length === 0) throw new VizpexError('NOT_FOUND', `Sequence "${args.sequence_id}" was not found.`);
      const seen = new Map<string, { path: string; exists: boolean; remote: boolean; clips: string[] }>();
      for (const seq of sequences) {
        for (const track of seq.tracks) {
          for (const clip of track.clips) {
            const path = clip.media_path;
            if (!path) continue;
            const remote = /^https?:\/\//i.test(path);
            let entry = seen.get(path);
            if (!entry) {
              let exists = false;
              if (!remote) {
                try {
                  await access(path);
                  exists = true;
                } catch {
                  exists = false;
                }
              }
              entry = { path, exists, remote, clips: [] };
              seen.set(path, entry);
            }
            entry.clips.push(clip.id);
          }
        }
      }
      const paths = [...seen.values()];
      const missing = paths.filter((p) => !p.remote && !p.exists);
      return {
        ok: true,
        revision: graph.revision,
        checked_paths: paths.length,
        missing_count: missing.length,
        remote_count: paths.filter((p) => p.remote).length,
        missing,
        paths,
      };
    },
  }),

  tool('vizpex.media.make_proxy', {
    title: 'Generate editing proxy',
    summary: 'Create a lightweight H.264 proxy (default 960 px wide, CRF 26, veryfast) for smooth timeline playback.',
    side_effect: 'filesystem',
    category: 'media.transcode',
    tags: ['media', 'proxy', 'transcode', 'performance', 'editing'],
    estimated_seconds: 20,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        max_width: s.int('Maximum proxy width in pixels.', { min: 160, max: 3840, default: 960 }),
        crf: s.int('Constant rate factor (lower = better quality).', { min: 0, max: 51, default: 26 }),
        preset: s.str('x264 speed preset (ultrafast..slow).', { default: 'veryfast' }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.generateProxy(args.input_path, args.output_path, {
        maxWidth: args.max_width ?? 960,
        crf: args.crf ?? 26,
        preset: args.preset ?? 'veryfast',
      });
      return { ok: true, ...result, link_hint: 'Call vizpex.clip.link_proxy with the clip_id and this output_path to attach it.' };
    },
  }),

  tool('vizpex.media.transcode', {
    title: 'Transcode media',
    summary: 'Transcode a video file with explicit codec, CRF, preset, pixel format, scaling, frame rate and audio options.',
    side_effect: 'filesystem',
    category: 'media.transcode',
    tags: ['media', 'transcode', 'ffmpeg', 'h264', 'h265', 'prores', 'encode'],
    estimated_seconds: 30,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        video_codec: s.enum('Video codec.', ['libx264', 'libx265', 'prores_ks', 'copy'], { default: 'libx264' }),
        audio_codec: s.enum('Audio codec.', ['aac', 'pcm_s24le', 'libopus', 'copy', 'none'], { default: 'aac' }),
        crf: s.int('Quality (lower = better) for x264/x265.', { min: 0, max: 51, default: 18 }),
        preset: s.str('Encoder speed preset.', { default: 'medium' }),
        pixel_format: s.str('Output pixel format (yuv420p, yuv422p10le, yuva444p10le).'),
        width: s.int('Output width in pixels (even).', { min: 16, max: 7680 }),
        height: s.int('Output height in pixels (even).', { min: 16, max: 4320 }),
        fps: s.num('Output frame rate.', { min: 1, max: 240 }),
        audio_bitrate_kbps: s.int('Audio bitrate in kbps.', { min: 32, max: 1024 }),
        sample_rate: s.int('Audio sample rate in Hz.', { min: 8000, max: 192000 }),
        channels: s.int('Audio channel count.', { min: 1, max: 8 }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.transcode(args.input_path, args.output_path, {
        videoCodec: args.video_codec ?? 'libx264',
        audioCodec: args.audio_codec ?? 'aac',
        crf: args.crf ?? 18,
        preset: args.preset ?? 'medium',
        ...(args.pixel_format ? { pixelFormat: args.pixel_format } : {}),
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
        ...(args.fps !== undefined ? { fps: args.fps } : {}),
        ...(args.audio_bitrate_kbps !== undefined ? { audioBitrateKbps: args.audio_bitrate_kbps } : {}),
        ...(args.sample_rate !== undefined ? { sampleRate: args.sample_rate } : {}),
        ...(args.channels !== undefined ? { channels: args.channels } : {}),
      });
      const probe = await ctx.ffmpeg.probe(result.output_path);
      return { ok: true, ...result, probe };
    },
  }),

  tool('vizpex.media.normalize', {
    title: 'Normalize media for editing',
    summary: 'Convert any source to an editing-friendly constant-frame-rate H.264/AAC MP4 (or 48 kHz stereo WAV for audio-only inputs).',
    side_effect: 'filesystem',
    category: 'media.transcode',
    tags: ['media', 'normalize', 'conform', 'cfr', 'editing', 'wav'],
    estimated_seconds: 25,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        fps: s.num('Constant frame rate for video outputs.', { min: 1, max: 240, default: 30 }),
        width: s.int('Target width in pixels.', { min: 16, max: 7680 }),
        height: s.int('Target height in pixels.', { min: 16, max: 4320 }),
        sample_rate: s.int('Audio sample rate in Hz.', { min: 8000, max: 192000, default: 48000 }),
        channels: s.int('Audio channels.', { min: 1, max: 8, default: 2 }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.normalizeMedia(args.input_path, args.output_path, {
        fps: args.fps ?? 30,
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
        sampleRate: args.sample_rate ?? 48000,
        channels: args.channels ?? 2,
      });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.normalize_audio_wav', {
    title: 'Extract normalized WAV audio',
    summary: 'Extract the audio stream as 48 kHz stereo 16-bit PCM WAV for upload to local speech-to-text.',
    side_effect: 'filesystem',
    category: 'media.transcode',
    tags: ['media', 'audio', 'wav', 'pcm', 'extract', 'transcribe'],
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        sample_rate: s.int('Sample rate in Hz.', { min: 8000, max: 192000, default: 48000 }),
        channels: s.int('Channel count.', { min: 1, max: 8, default: 2 }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.normalizeAudioToWav(args.input_path, args.output_path, { sampleRate: args.sample_rate ?? 48000, channels: args.channels ?? 2 });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.extract_frame', {
    title: 'Extract a frame as an image',
    summary: 'Extract one frame at time_sec from a video and save it as a JPEG/PNG image (optionally scaled).',
    side_effect: 'filesystem',
    category: 'media.frames',
    tags: ['media', 'frame', 'still', 'thumbnail', 'jpg', 'extract'],
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        time_sec: s.num('Time in seconds (0 = first frame).', { min: 0 }),
        width: s.int('Optional output width in pixels.', { min: 16, max: 7680 }),
        height: s.int('Optional output height in pixels.', { min: 16, max: 4320 }),
      },
      ['input_path', 'output_path', 'time_sec'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.extractFrame(args.input_path, args.output_path, args.time_sec, {
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
      });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.extract_frames', {
    title: 'Extract frames at multiple timestamps',
    summary: 'Extract a set of stills at the given timestamps into an output directory (frame_0001.jpg, frame_0002.jpg, ...) for review or diffing.',
    side_effect: 'filesystem',
    category: 'media.frames',
    tags: ['media', 'frame', 'stills', 'batch', 'review', 'extract'],
    input_schema: obj(
      {
        input_path: INPUT,
        output_dir: s.str('Directory where frame_0001.jpg, ... are written.', { minLength: 1 }),
        timestamps_sec: s.arr('Timeline times in seconds to extract.', s.num('Time in seconds.', { min: 0 }), { minItems: 1, maxItems: 48 }),
        width: s.int('Optional output width in pixels.', { min: 16, max: 7680 }),
        height: s.int('Optional output height in pixels.', { min: 16, max: 4320 }),
      },
      ['input_path', 'output_dir', 'timestamps_sec'],
    ),
    handler: async (args, ctx) => {
      await mkdir(args.output_dir, { recursive: true });
      const frames: Array<{ index: number; time_sec: number; output_path: string }> = [];
      const timestamps = args.timestamps_sec as number[];
      for (let i = 0; i < timestamps.length; i += 1) {
        const time = timestamps[i]!;
        const outputPath = join(args.output_dir, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
        await ctx.ffmpeg.extractFrame(args.input_path, outputPath, time, {
          ...(args.width !== undefined ? { width: args.width } : {}),
          ...(args.height !== undefined ? { height: args.height } : {}),
        });
        frames.push({ index: i + 1, time_sec: time, output_path: outputPath });
      }
      return { ok: true, output_dir: args.output_dir, count: frames.length, frames };
    },
  }),

  tool('vizpex.media.contact_sheet', {
    title: 'Generate contact sheet',
    summary: 'Build a single tiled contact-sheet image sampling the whole video evenly (columns × rows frames).',
    side_effect: 'filesystem',
    category: 'media.frames',
    tags: ['media', 'contact sheet', 'storyboard', 'grid', 'overview', 'review'],
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        columns: s.int('Grid columns.', { min: 1, max: 8, default: 4 }),
        rows: s.int('Grid rows.', { min: 1, max: 8, default: 3 }),
        frame_width: s.int('Width of each tile in pixels.', { min: 80, max: 1920, default: 480 }),
        frame_height: s.int('Optional height of each tile in pixels.', { min: 45, max: 1080 }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.contactSheet(args.input_path, args.output_path, {
        columns: args.columns ?? 4,
        rows: args.rows ?? 3,
        frameWidth: args.frame_width ?? 480,
        ...(args.frame_height !== undefined ? { frameHeight: args.frame_height } : {}),
      });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.waveform_image', {
    title: 'Render audio waveform image',
    summary: 'Render a waveform PNG of the audio stream (blue-dominant waveform on a dark background) for review sheets.',
    side_effect: 'filesystem',
    category: 'media.frames',
    tags: ['media', 'audio', 'waveform', 'image', 'review', 'ffmpeg'],
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        width: s.int('Image width in pixels.', { min: 200, max: 4000, default: 1600 }),
        height: s.int('Image height in pixels.', { min: 60, max: 1200, default: 240 }),
        color: s.str('Waveform colour in 0xRRGGBB form.', { pattern: '^0x[0-9a-fA-F]{6}$', default: '0x33D6FF' }),
      },
      ['input_path', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const probe = await ctx.ffmpeg.probe(args.input_path);
      if (!probe.has_audio) throw new VizpexError('NO_AUDIO_STREAM', 'Waveform rendering requires an audio stream.');
      await mkdir(dirname(args.output_path), { recursive: true });
      const filter = `aformat=channel_layouts=mono,showwavespic=s=${args.width ?? 1600}x${args.height ?? 240}:colors=${args.color ?? '0x33D6FF'}[wave]`;
      await ctx.ffmpeg.runRaw(['-i', args.input_path, '-filter_complex', filter, '-map', '[wave]', '-frames:v', '1', '-update', '1', args.output_path]);
      return { ok: true, output_path: args.output_path, width: args.width ?? 1600, height: args.height ?? 240 };
    },
  }),

  tool('vizpex.media.analyze_loudness', {
    title: 'Measure loudness (EBU R128)',
    summary: 'Measure integrated loudness (LUFS), true peak (dBTP), loudness range and threshold of a file with FFmpeg loudnorm analysis.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.audio',
    tags: ['media', 'audio', 'loudness', 'lufs', 'true peak', 'r128', 'measure'],
    input_schema: obj(
      {
        input_path: INPUT,
        target_lufs: s.num('Target integrated loudness used for the analysis offset.', { min: -40, max: 0, default: -14 }),
        true_peak_db: s.num('Target true peak used for the analysis offset.', { min: -12, max: 0, default: -1 }),
      },
      ['input_path'],
    ),
    handler: async (args, ctx) => {
      const measured = await ctx.ffmpeg.analyzeLoudness(args.input_path, args.target_lufs ?? -14, args.true_peak_db ?? -1);
      return { ok: true, input_path: args.input_path, integrated_lufs: measured.input_i, true_peak_db: measured.input_tp, loudness_range_lu: measured.input_lra, measured };
    },
  }),

  tool('vizpex.media.check_loudness_for_preset', {
    title: 'Check loudness against a delivery preset',
    summary: 'Measure a file and compare it with a preset loudness target (Netflix −27 LKFS/−2 dBTP, BBC −23 LUFS, social −14 LUFS, etc.).',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.audio',
    tags: ['media', 'audio', 'loudness', 'compliance', 'netflix', 'bbc', 'broadcast', 'measure'],
    input_schema: obj({ input_path: INPUT, preset: s.str('Delivery preset id or alias.') }, ['input_path', 'preset']),
    handler: async (args, ctx) => {
      const preset = getPreset(args.preset);
      const measured = await ctx.ffmpeg.analyzeLoudness(args.input_path, preset.audio.integrated_lufs, preset.audio.true_peak_db);
      const report = checkLoudness(measured.input_i, measured.input_tp, preset.id);
      return { ok: true, input_path: args.input_path, preset_id: preset.id, measured, report, compliant: report.ok };
    },
  }),

  tool('vizpex.media.normalize_loudness', {
    title: 'Normalize audio loudness',
    summary: 'Two-pass loudnorm the audio stream to an integrated LUFS target and true-peak ceiling, writing WAV/M4A/other audio.',
    side_effect: 'filesystem',
    category: 'media.audio',
    tags: ['media', 'audio', 'loudness', 'loudnorm', 'normalize', 'master'],
    estimated_seconds: 20,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        integrated_lufs: s.num('Target integrated loudness in LUFS.', { min: -40, max: -5 }),
        true_peak_db: s.num('True-peak ceiling in dBTP.', { min: -12, max: 0, default: -1 }),
        audio_codec: s.enum('Output audio codec.', ['pcm_s16le', 'pcm_s24le', 'aac'], { default: 'pcm_s24le' }),
        audio_bitrate_kbps: s.int('AAC bitrate in kbps.', { min: 64, max: 512, default: 256 }),
        sample_rate: s.int('Output sample rate.', { min: 8000, max: 192000, default: 48000 }),
        channels: s.int('Output channels.', { min: 1, max: 8, default: 2 }),
      },
      ['input_path', 'output_path', 'integrated_lufs'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.normalizeLoudness(args.input_path, args.output_path, {
        integratedLufs: args.integrated_lufs,
        truePeakDb: args.true_peak_db ?? -1,
        audioCodec: args.audio_codec ?? 'pcm_s24le',
        audioBitrateKbps: args.audio_bitrate_kbps ?? 256,
        sampleRate: args.sample_rate ?? 48000,
        channels: args.channels ?? 2,
      });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.detect_silence', {
    title: 'Detect silence',
    summary: 'Find silent intervals below a noise floor with FFmpeg silencedetect (for tight cuts and jump-cut planning).',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.audio',
    tags: ['media', 'audio', 'silence', 'silencedetect', 'cuts', 'jump cut', 'inspect'],
    input_schema: obj(
      {
        input_path: INPUT,
        noise_db: s.num('Noise floor in dB (e.g. -35).', { min: -80, max: 0, default: -35 }),
        min_silence_sec: s.num('Minimum silence duration in seconds.', { min: 0.05, max: 30, default: 0.35 }),
      },
      ['input_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.detectSilence(args.input_path, { noiseDb: args.noise_db ?? -35, minSilenceSec: args.min_silence_sec ?? 0.35 });
      return { ok: true, input_path: args.input_path, ...result };
    },
  }),

  tool('vizpex.media.detect_scene_cuts', {
    title: 'Detect scene cuts',
    summary: 'Detect hard cuts in a video using FFmpeg scene-change scoring and return cut times in seconds.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.video',
    tags: ['media', 'video', 'scene', 'cuts', 'shots', 'detect', 'reference'],
    input_schema: obj(
      {
        input_path: INPUT,
        threshold: s.num('Scene change threshold 0.01–0.99 (lower = more cuts).', { min: 0.01, max: 0.99, default: 0.3 }),
      },
      ['input_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.detectSceneCuts(args.input_path, { threshold: args.threshold ?? 0.3 });
      return { ok: true, input_path: args.input_path, ...result, cut_count: result.cuts_sec.length };
    },
  }),

  tool('vizpex.media.xfade', {
    title: 'Cross-fade two clips into one file',
    summary: 'Render a video transition between two files with FFmpeg xfade plus audio acrossfade, returning the new file path.',
    side_effect: 'filesystem',
    category: 'media.video',
    tags: ['media', 'video', 'xfade', 'transition', 'crossfade', 'render'],
    estimated_seconds: 20,
    input_schema: obj(
      {
        input_a: s.str('Path of the outgoing clip.', { minLength: 1 }),
        input_b: s.str('Path of the incoming clip.', { minLength: 1 }),
        output_path: OUTPUT,
        transition: s.enum('xfade transition style.', XFADE_TRANSITIONS, { default: 'fade' }),
        duration_sec: s.num('Transition duration in seconds.', { min: 0.05, max: 10, default: 0.5 }),
        offset_sec: s.num('Offset in seconds where the transition starts (defaults to end of A minus duration).', { min: 0 }),
      },
      ['input_a', 'input_b', 'output_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.xfade(args.input_a, args.input_b, args.output_path, {
        transition: args.transition ?? 'fade',
        durationSec: args.duration_sec ?? 0.5,
        ...(args.offset_sec !== undefined ? { offsetSec: args.offset_sec } : {}),
      });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.prores_4444_alpha', {
    title: 'Export ProRes 4444 alpha overlay',
    summary: 'Encode a clip with transparency as a 10-bit ProRes 4444 (yuva444p10le) alpha overlay for compositing.',
    side_effect: 'filesystem',
    category: 'media.video',
    tags: ['media', 'video', 'prores', 'alpha', 'overlay', 'transparency', 'render'],
    estimated_seconds: 25,
    input_schema: obj({ input_path: INPUT, output_path: OUTPUT }, ['input_path', 'output_path']),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.proRes4444AlphaOverlay(args.input_path, args.output_path);
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.burn_subtitles', {
    title: 'Burn subtitles into video',
    summary: 'Hard-code an SRT/ASS sidecar into a video file with FFmpeg subtitles filter (H.264/AAC MP4).',
    side_effect: 'filesystem',
    category: 'media.export',
    tags: ['media', 'video', 'subtitles', 'burn', 'captions', 'render'],
    estimated_seconds: 25,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        subtitle_path: s.str('Path to the .srt or .ass subtitle file.', { minLength: 1 }),
        crf: s.int('x264 CRF quality.', { min: 0, max: 51, default: 18 }),
      },
      ['input_path', 'output_path', 'subtitle_path'],
    ),
    handler: async (args, ctx) => {
      const result = await ctx.ffmpeg.burnSubtitles(args.input_path, args.output_path, args.subtitle_path, { crf: args.crf ?? 18 });
      return { ok: true, ...result };
    },
  }),

  tool('vizpex.media.export_preset', {
    title: 'Export video with a delivery preset',
    summary: 'Render a file for a delivery preset: scale/crop to target frame size, fps, H.264 encode, optional subtitle burn-in and two-pass loudnorm to the preset loudness target, followed by a loudness compliance report.',
    side_effect: 'filesystem',
    category: 'media.export',
    tags: ['media', 'export', 'preset', 'render', 'delivery', 'loudness', 'h264', 'reels', 'netflix', 'bbc'],
    estimated_seconds: 45,
    input_schema: obj(
      {
        input_path: INPUT,
        output_path: OUTPUT,
        preset: s.str('Delivery preset id or alias (reels, youtube, square, netflix, bbc, dcmp).'),
        width: s.int('Override output width in pixels.', { min: 16, max: 7680 }),
        height: s.int('Override output height in pixels.', { min: 16, max: 4320 }),
        fps: s.num('Override output frame rate.', { min: 1, max: 240 }),
        crf: s.int('x264 CRF quality (lower = better, default 18).', { min: 0, max: 51, default: 18 }),
        burn_subtitles_path: s.str('Optional SRT/ASS file to hard-code into the picture.'),
        loudnorm: s.enum('Loudness normalization mode.', ['two-pass', 'single-pass', 'off'], { default: 'two-pass' }),
      },
      ['input_path', 'output_path', 'preset'],
    ),
    handler: async (args, ctx) => {
      const preset = getPreset(args.preset);
      const result = await ctx.ffmpeg.exportWithPreset(args.input_path, args.output_path, {
        presetId: preset.id,
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
        ...(args.fps !== undefined ? { fps: args.fps } : {}),
        crf: args.crf ?? 18,
        ...(args.burn_subtitles_path ? { burnSubtitlesPath: args.burn_subtitles_path } : {}),
        loudnorm: (args.loudnorm ?? 'two-pass') as 'two-pass' | 'single-pass' | 'off',
      });
      const measured = result.loudness_measured;
      const loudnessCompliance = measured && Number.isFinite(measured.input_i) && Number.isFinite(measured.input_tp) ? checkLoudness(measured.input_i, measured.input_tp, preset.id) : null;
      return {
        ok: true,
        ...result,
        preset_label: preset.label,
        width: result.width,
        height: result.height,
        loudness_compliance: loudnessCompliance,
        captions_sidecar_formats: preset.caption_sidecar_formats,
      };
    },
  }),

  tool('vizpex.media.verify_file', {
    title: 'Verify exported file',
    summary: 'Probe, fully decode and measure loudness of a rendered file to confirm it is valid and ready for delivery.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'media.export',
    tags: ['media', 'verify', 'qa', 'decode', 'delivery', 'loudness', 'inspect'],
    input_schema: obj(
      {
        input_path: INPUT,
        preset: s.str('Optional preset to check loudness compliance against.'),
        loudness_target_lufs: s.num('Target integrated loudness used when no preset is given.', { min: -40, max: 0, default: -14 }),
        loudness_target_tp: s.num('Target true peak used when no preset is given.', { min: -12, max: 0, default: -1 }),
      },
      ['input_path'],
    ),
    handler: async (args, ctx) => {
      const preset = args.preset ? getPreset(args.preset) : null;
      const verified = await ctx.ffmpeg.verifyFile(args.input_path, {
        loudnessTargetLufs: preset ? preset.audio.integrated_lufs : (args.loudness_target_lufs ?? -14),
        loudnessTargetTp: preset ? preset.audio.true_peak_db : (args.loudness_target_tp ?? -1),
      });
      const loudness = verified.loudness;
      const compliance = preset && loudness && Number.isFinite(loudness.input_i) && Number.isFinite(loudness.input_tp) ? checkLoudness(loudness.input_i, loudness.input_tp, preset.id) : null;
      return {
        ok: verified.decodable,
        input_path: args.input_path,
        decodable: verified.decodable,
        decode_errors: verified.decode_errors,
        probe: verified.probe,
        loudness,
        preset_id: preset?.id ?? null,
        loudness_compliance: compliance,
      };
    },
  }),

  tool('vizpex.media.import_and_place', {
    title: 'Place a local media file on the timeline',
    summary: 'Probe a local file, detect its media kind (video, audio or image), and add it to the matching track of a sequence in one call.',
    side_effect: 'project',
    category: 'media.edit',
    tags: ['media', 'import', 'place', 'timeline', 'clip', 'add'],
    input_schema: obj(
      {
        path: INPUT,
        start_sec: s.num('Timeline start in seconds (default 0).', { min: 0, default: 0 }),
        end_sec: s.num('Explicit timeline end in seconds (defaults to start + media duration; images default to 4s).', { exclusiveMin: 0 }),
        sequence_id: s.str('Target sequence id (defaults to active).'),
        track_id: s.str('Explicit target track id.'),
        name: s.str('Clip name override.'),
        expected_revision: EXPECTED_REVISION,
      },
      ['path', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      const probe = await ctx.ffmpeg.probe(args.path);
      const lower = args.path.toLowerCase();
      const isImage = !probe.has_video && /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(lower);
      const mediaKind = probe.has_video ? (isImage ? 'image' : 'video') : 'audio';
      if (!probe.has_video && !probe.has_audio && !isImage) throw new VizpexError('NO_MEDIA_STREAMS', 'The file has neither a video nor an audio stream.');
      const start = args.start_sec ?? 0;
      const naturalDuration = isImage ? 4 : Math.max(0.1, probe.duration_sec);
      const end = args.end_sec ?? Number((start + naturalDuration).toFixed(3));
      const applied = await applyAndReadback(ctx, [
        {
          op: 'clip.add',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          ...(args.track_id ? { track_id: args.track_id } : {}),
          clip: {
            name: args.name ?? args.path.split(/[\\/]/).pop() ?? 'Clip',
            media_path: args.path,
            media_kind: mediaKind,
            start_sec: start,
            end_sec: end,
            source_in_sec: 0,
            source_out_sec: isImage ? end - start : Number((end - start).toFixed(3)),
            enabled: true,
            properties: {},
          },
        },
      ]);
      const change = applied.patchResult.changes[applied.patchResult.changes.length - 1];
      return appliedResponse(applied, { clip_id: change?.target_id ?? null, sequence_id: change?.sequence_id ?? null, media_kind: mediaKind, start_sec: start, end_sec: end, probe });
    },
  }),
];

// Re-export for callers that want to build import patches themselves.
export type { EditorPatch };
export const MEDIA_TOOL_PRESET_IDS = PRESET_IDS;
export const mediaToolList = mediaTools;
