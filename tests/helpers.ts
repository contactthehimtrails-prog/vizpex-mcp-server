import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type VizpexConfig } from '../src/config.js';

/** Create an isolated temp directory for one test file/suite. */
export async function makeTempDir(prefix = 'vizpex-test-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** Environment for a fully isolated local test configuration. */
export function isolatedEnv(dir: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    VIZPEX_ADAPTER: 'local',
    VIZPEX_PROJECT_STORE: join(dir, 'project.json'),
    VIZPEX_STATE_DIR: join(dir, 'state'),
    VIZPEX_ASSET_ROOT: join(dir, 'assets'),
    VIZPEX_HTTP_HOST: '127.0.0.1',
    VIZPEX_HTTP_PORT: '0',
    ...extra,
  };
}

/** Build a VizpexConfig that never touches the user's home directory. */
export function testConfig(dir: string, env: Record<string, string | undefined> = {}, options: { profile?: string } = {}): VizpexConfig {
  return loadConfig({
    profile: options.profile,
    env: isolatedEnv(dir, env),
    cwd: dir,
  });
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Spawn a process with an argument array (never a shell string) and capture output. */
export function runCommand(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string } = {},
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 60_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

/** Python interpreter used for stdlib scripts: env override, else python3 on POSIX and python on Windows. */
export function pythonBinary(): string {
  if (process.env.VIZPEX_TEST_PYTHON) return process.env.VIZPEX_TEST_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

/** Optional interpreter for Pillow/whisper/rembg-dependent script tests. */
export function optionalPythonBinary(): string | null {
  if (process.env.VIZPEX_TEST_OPTIONAL_PYTHON) return process.env.VIZPEX_TEST_OPTIONAL_PYTHON;
  if (process.platform !== 'win32') {
    // Local convenience only; tests skip cleanly when the environment is absent.
    return '/Users/arket/Desktop/reel-studio/.venv/bin/python';
  }
  return null;
}

interface BinaryStatus {
  available: boolean;
  version: string;
}

const binaryCache = new Map<string, BinaryStatus>();

/** Check whether an executable is runnable (`<bin> -version`). */
export async function binaryStatus(bin: string): Promise<BinaryStatus> {
  const cached = binaryCache.get(bin);
  if (cached) return cached;
  try {
    const result = await runCommand(bin, ['-version'], { timeoutMs: 10_000 });
    const status: BinaryStatus = {
      available: result.code === 0,
      version: result.stdout.split('\n')[0]?.trim() ?? '',
    };
    binaryCache.set(bin, status);
    return status;
  } catch {
    const status: BinaryStatus = { available: false, version: '' };
    binaryCache.set(bin, status);
    return status;
  }
}

export function ffmpegBinary(): string {
  return process.env.VIZPEX_FFMPEG || 'ffmpeg';
}

export function ffprobeBinary(): string {
  return process.env.VIZPEX_FFPROBE || 'ffprobe';
}

/** True when both ffmpeg and ffprobe respond. Tests that need real media skip when false. */
export async function hasFfmpeg(): Promise<boolean> {
  const [a, b] = await Promise.all([binaryStatus(ffmpegBinary()), binaryStatus(ffprobeBinary())]);
  return a.available && b.available;
}

/** Extract the first JSON object from mixed stdout (optional libraries may print warnings). */
export function parseJsonOutput(stdout: string): any {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error(`No JSON object found in output: ${stdout.slice(0, 400)}`);
  return JSON.parse(stdout.slice(start, end + 1));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
