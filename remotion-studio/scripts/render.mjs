#!/usr/bin/env node
/**
 * Render a Vizpex Remotion composition from the command line.
 *
 *   node scripts/render.mjs --composition KineticCaptions --output out/captions.mp4
 *   node scripts/render.mjs --composition HookAndCTACard --still --frame 45 --output out/hook.png
 *   node scripts/render.mjs --composition HookAndCTACard --props props.json --output out/cta.mp4
 *   node scripts/render.mjs --list
 *
 * Flags:
 *   -c, --composition <id>     Composition id (default: KineticCaptions)
 *   -o, --output <path>        Output file (default: out/<composition>-<timestamp>.<ext>)
 *       --props <file.json>    inputProps JSON file (matches Phase B routing props)
 *       --codec <name>         h264 (default), prores, vp8, vp9, gif ...
 *       --crf <n>              Constant rate factor for h264/vp8/vp9 (default 18)
 *       --pixel-format <fmt>   Override pixel format
 *       --frame <n>            Still frame (default 0 with --still, otherwise frame 0 of a --frames range)
 *       --frames <a-b>         Render only frames a..b (inclusive)
 *       --still                Render a single still image instead of a video
 *       --scale <n>            Output scale (default 1)
 *       --concurrency <n>      Render concurrency (default 2)
 *       --browser-executable   Existing Chrome/Chromium binary to reuse
 *       --list                 List available compositions and exit
 *       --verbose              Stream Remotion logs to stderr
 *
 * Browser resolution order: --browser-executable, VIZPEX_BROWSER_EXECUTABLE,
 * REMOTION_BROWSER_EXECUTABLE, then Remotion's own managed browser.
 *
 * Prints one JSON summary object on stdout. Nothing is uploaded anywhere.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { getCompositions, renderMedia, renderStill, selectComposition } from '@remotion/renderer';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = resolve(SCRIPT_DIR, '..');

class CliError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'CliError';
    this.details = details;
  }
}

function parseArgs(argv) {
  const options = {
    composition: 'KineticCaptions',
    output: null,
    props: null,
    codec: null,
    crf: null,
    pixelFormat: null,
    frame: null,
    frames: null,
    still: false,
    scale: 1,
    concurrency: 2,
    browserExecutable: null,
    list: false,
    verbose: false,
    outDir: null,
  };
  const takesValue = new Set([
    '--composition',
    '-c',
    '--output',
    '-o',
    '--props',
    '--codec',
    '--crf',
    '--pixel-format',
    '--frame',
    '--frames',
    '--scale',
    '--concurrency',
    '--browser-executable',
    '--out-dir',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--still') options.still = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*?/, ''));
      process.exit(0);
    } else if (takesValue.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined) throw new CliError(`Missing value for ${arg}`);
      i += 1;
      if (arg === '--composition' || arg === '-c') options.composition = value;
      else if (arg === '--output' || arg === '-o') options.output = value;
      else if (arg === '--props') options.props = value;
      else if (arg === '--codec') options.codec = value;
      else if (arg === '--crf') options.crf = Number(value);
      else if (arg === '--pixel-format') options.pixelFormat = value;
      else if (arg === '--frame') options.frame = Number(value);
      else if (arg === '--frames') options.frames = value;
      else if (arg === '--scale') options.scale = Number(value);
      else if (arg === '--concurrency') options.concurrency = Number(value);
      else if (arg === '--browser-executable') options.browserExecutable = value;
      else if (arg === '--out-dir') options.outDir = value;
    } else {
      throw new CliError(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function loadProps(propsPath) {
  if (!propsPath) return {};
  const abs = isAbsolute(propsPath) ? propsPath : resolve(process.cwd(), propsPath);
  if (!existsSync(abs)) throw new CliError(`Props file not found: ${abs}`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (error) {
    throw new CliError(`Props file is not valid JSON: ${abs} (${error.message})`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError('Props JSON must be an object at the top level.');
  }
  return parsed;
}

function parseFrameRange(value, totalFrames) {
  if (!value) return null;
  const match = /^(\d+)-(\d+)$/.exec(value.trim());
  if (!match) throw new CliError('--frames must look like "0-59"');
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (start < 0 || end < start || end >= totalFrames) {
    throw new CliError(`--frames range ${value} is outside 0..${totalFrames - 1}`);
  }
  return [start, end];
}

function inferCodec(outputPath, requested) {
  if (requested) return requested;
  const ext = extname(outputPath).toLowerCase();
  if (ext === '.mov') return 'prores';
  if (ext === '.webm') return 'vp9';
  if (ext === '.gif') return 'gif';
  return 'h264';
}

function stillImageFormat(outputPath) {
  const ext = extname(outputPath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
  if (ext === '.webp') return 'webp';
  return 'png';
}

async function main() {
  const started = Date.now();
  const options = parseArgs(process.argv.slice(2));
  const inputProps = loadProps(options.props);
  const browserExecutable =
    options.browserExecutable ||
    process.env.VIZPEX_BROWSER_EXECUTABLE ||
    process.env.REMOTION_BROWSER_EXECUTABLE ||
    null;
  if (browserExecutable && !existsSync(browserExecutable)) {
    throw new CliError(`Browser executable not found: ${browserExecutable}`);
  }
  const logLevel = options.verbose ? 'info' : 'error';
  const entryPoint = join(STUDIO_ROOT, 'src', 'index.ts');
  const publicDir = join(STUDIO_ROOT, 'public');
  const outDir = options.outDir ? resolve(process.cwd(), options.outDir) : null;
  const createdBundleDir = outDir !== null;
  if (outDir) mkdirSync(outDir, { recursive: true });

  const bundleStart = Date.now();
  const serveUrl = await bundle({
    entryPoint,
    publicDir,
    ...(outDir ? { outDir } : {}),
    onProgress: (percent) => {
      if (options.verbose) process.stderr.write(`[bundle] ${percent}%\n`);
    },
  });

  const rendererOptions = {
    serveUrl,
    browserExecutable,
    logLevel,
    inputProps,
  };

  try {
    const compositions = await getCompositions(serveUrl, {
      browserExecutable,
      logLevel,
      inputProps,
    });

    if (options.list) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            compositions: compositions.map((c) => ({
              id: c.id,
              width: c.width,
              height: c.height,
              fps: c.fps,
              durationInFrames: c.durationInFrames,
              defaultProps: c.defaultProps ?? null,
            })),
            duration_ms: Date.now() - started,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }

    const compositionMeta = compositions.find((c) => c.id === options.composition);
    if (!compositionMeta) {
      throw new CliError(
        `Unknown composition "${options.composition}". Available: ${compositions.map((c) => c.id).join(', ')}`,
      );
    }

    const composition = await selectComposition({ ...rendererOptions, id: options.composition });

    if (options.still) {
      const frame = options.frame ?? 0;
      if (!Number.isFinite(frame) || frame < 0 || frame >= composition.durationInFrames) {
        throw new CliError(`--frame ${frame} is outside 0..${composition.durationInFrames - 1}`);
      }
      const ext = '.png';
      const output = options.output
        ? resolve(process.cwd(), options.output)
        : join(STUDIO_ROOT, 'out', `${options.composition}-frame-${frame}${ext}`);
      mkdirSync(dirname(output), { recursive: true });
      await renderStill({
        composition,
        serveUrl,
        output,
        frame: Math.round(frame),
        inputProps,
        imageFormat: stillImageFormat(output),
        browserExecutable,
        logLevel,
        overwrite: true,
        scale: options.scale,
      });
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            mode: 'still',
            composition: composition.id,
            output,
            frame: Math.round(frame),
            width: composition.width,
            height: composition.height,
            fps: composition.fps,
            durationInFrames: composition.durationInFrames,
            bytes: statSync(output).size,
            browser_executable: browserExecutable,
            bundle_ms: Date.now() - bundleStart,
            duration_ms: Date.now() - started,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }

    const frameRange = parseFrameRange(options.frames, composition.durationInFrames);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const output = options.output
      ? resolve(process.cwd(), options.output)
      : join(STUDIO_ROOT, 'out', `${options.composition}-${timestamp}.mp4`);
    mkdirSync(dirname(output), { recursive: true });

    const codec = inferCodec(output, options.codec);
    const isProRes = codec === 'prores';
    const isWebm = codec === 'vp9' || codec === 'vp8';
    const pixelFormat = options.pixelFormat ?? (isProRes ? 'yuva444p10le' : isWebm ? 'yuva420p' : 'yuv420p');
    const crf = options.crf ?? 18;

    const mediaOptions = {
      composition,
      serveUrl,
      codec,
      outputLocation: output,
      inputProps,
      browserExecutable,
      concurrency: options.concurrency,
      overwrite: true,
      logLevel,
      pixelFormat,
      scale: options.scale,
      muted: false,
      enforceAudioTrack: false,
      ...(frameRange ? { frameRange } : {}),
      ...(codec === 'h264' || isWebm ? { crf } : {}),
      ...(isProRes ? { proResProfile: '4444' } : {}),
      onProgress: ({ progress }) => {
        if (options.verbose) process.stderr.write(`[render] ${Math.round(progress * 100)}%\n`);
      },
    };

    await renderMedia(mediaOptions);

    if (!existsSync(output)) throw new CliError(`Render finished but output is missing: ${output}`);

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          mode: 'video',
          composition: composition.id,
          output,
          codec,
          pixelFormat,
          width: composition.width,
          height: composition.height,
          fps: composition.fps,
          durationInFrames: frameRange ? frameRange[1] - frameRange[0] + 1 : composition.durationInFrames,
          frame_range: frameRange,
          bytes: statSync(output).size,
          browser_executable: browserExecutable,
          bundle_ms: Date.now() - bundleStart,
          duration_ms: Date.now() - started,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    if (createdBundleDir && outDir) {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  const isCli = error instanceof CliError;
  process.stderr.write(`[render] ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
  process.stdout.write(
    `${JSON.stringify({
      ok: false,
      code: isCli ? 'INVALID_ARGUMENTS' : 'RENDER_FAILED',
      error: error instanceof Error ? error.message : String(error),
      ...(isCli && error.details ? { details: error.details } : {}),
    })}\n`,
  );
  process.exit(1);
});
