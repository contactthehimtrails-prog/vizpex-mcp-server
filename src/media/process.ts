import { execFile, spawn } from 'node:child_process';

export interface RunProcessOptions {
  timeoutMs?: number;
  maxBufferBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
}

export interface ProcessOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

export interface ProcessBufferOutput {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

export class ProcessError extends Error {
  readonly file: string;
  readonly args: string[];
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly stdout: string;
  readonly timedOut: boolean;

  constructor(options: {
    file: string;
    args: string[];
    message: string;
    exitCode: number | null;
    signal?: NodeJS.Signals | null;
    stderr?: string;
    stdout?: string;
    timedOut?: boolean;
  }) {
    super(options.message);
    this.name = 'ProcessError';
    this.file = options.file;
    this.args = options.args;
    this.exitCode = options.exitCode;
    this.signal = options.signal ?? null;
    this.stderr = options.stderr ?? '';
    this.stdout = options.stdout ?? '';
    this.timedOut = options.timedOut ?? false;
  }
}

interface ExecFileError extends Error {
  code?: number | string | null;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

/**
 * Run a local binary with an argument array. Shell interpolation is never used.
 * Output is bounded and the child is SIGKILLed at the timeout.
 */
export function runProcess(file: string, args: string[], options: RunProcessOptions = {}): Promise<ProcessOutput> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxBuffer = options.maxBufferBytes ?? 32 * 1024 * 1024;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        maxBuffer,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        cwd: options.cwd,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const err = error as ExecFileError | null;
        if (err) {
          const timedOut = Boolean(err.killed) && (err.code === null || err.code === undefined || err.code === 'ETIMEDOUT' || /timed?\s*out/i.test(err.message));
          const message = timedOut
            ? `${file} timed out after ${timeoutMs} ms.`
            : `${file} exited with ${err.code ?? err.signal ?? 'an error'}: ${String(stderr || err.message).trim().slice(0, 2_000)}`;
          reject(
            new ProcessError({
              file,
              args,
              message,
              exitCode: typeof err.code === 'number' ? err.code : null,
              signal: err.signal ?? null,
              stderr: String(stderr ?? ''),
              stdout: String(stdout ?? ''),
              timedOut,
            }),
          );
          return;
        }
        resolve({ stdout, stderr, exitCode: 0, durationMs: Date.now() - started });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    } else {
      child.stdin?.end();
    }
  });
}

/** Run a local binary and capture raw stdout bytes (e.g. decoded PCM or RGB frames). */
export function runProcessBuffer(file: string, args: string[], options: RunProcessOptions = {}): Promise<ProcessBufferOutput> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxBuffer = options.maxBufferBytes ?? 256 * 1024 * 1024;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;

    const finishReject = (message: string, exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ProcessError({
          file,
          args,
          message,
          exitCode,
          signal,
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          timedOut,
        }),
      );
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        child.kill('SIGKILL');
        finishReject(`${file} output exceeded the ${maxBuffer} byte limit.`, null, null);
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= 2 * 1024 * 1024) stderrChunks.push(chunk);
    });
    child.on('error', (error) => {
      finishReject(`${file} could not be started: ${error.message}`, null, null);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      if (timedOut) {
        finishReject(`${file} timed out after ${timeoutMs} ms.`, code, signal);
        return;
      }
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim().slice(0, 2_000);
        finishReject(`${file} exited with ${code ?? signal ?? 'an error'}: ${stderr}`, code, signal);
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: 0,
        durationMs: Date.now() - started,
      });
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}
