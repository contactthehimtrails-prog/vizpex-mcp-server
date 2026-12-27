import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { paths } from './paths.js';

export type CapabilityProfile = 'readonly' | 'editor' | 'admin';

export const PROFILE_RANK: Record<CapabilityProfile, number> = {
  readonly: 0,
  editor: 1,
  admin: 2,
};

export interface VizpexConfig {
  version: string;
  packageRoot: string;
  profile: CapabilityProfile;
  allowAdmin: boolean;
  adapter: 'local' | 'bridge';
  projectStore: string;
  stateDir: string;
  bridgeUrl: string;
  bridgeToken?: string;
  assetRoot: string;
  ffmpegPath: string;
  ffprobePath: string;
  pythonPath: string;
  ffmpegTimeoutMs: number;
  remotionStudioUrl?: string;
  browserExecutable?: string;
  defaultPreset: string;
  httpHost: string;
  httpPort: number;
  publicUrl?: string;
  oauthPassword?: string;
  oauthAutoApprove: boolean;
  oauthAccessTokenTtlSec: number;
  oauthRefreshTokenTtlSec: number;
  whisper: {
    model: string;
    device: string;
    computeType: string;
  };
  providers: {
    pexelsApiKey?: string;
    pixabayApiKey?: string;
    freesoundApiKey?: string;
    unsplashAccessKey?: string;
  };
}

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(paths.root, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function expandHome(input: string, home = homedir()): string {
  if (input === '~') return home;
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(home, input.slice(2));
  return isAbsolute(input) ? input : resolve(input);
}

export function parseIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function boolEnv(raw: string | undefined, fallback = false): boolean {
  if (raw === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

export function resolveProfile(requestedRaw: string | undefined, env: NodeJS.ProcessEnv = process.env): CapabilityProfile {
  const requested = (requestedRaw ?? env.VIZPEX_PROFILE ?? 'editor').trim().toLowerCase();
  if (requested !== 'readonly' && requested !== 'editor' && requested !== 'admin') {
    throw new Error(`Invalid capability profile "${requestedRaw}". Expected readonly, editor, or admin.`);
  }
  const allowAdmin = boolEnv(env.VIZPEX_ALLOW_ADMIN, false);
  if (requested === 'admin' && !allowAdmin) {
    throw new Error(
      'The admin profile is locked. Set VIZPEX_ALLOW_ADMIN=1 to enable destructive and experimental tools.',
    );
  }
  return requested;
}

export interface LoadConfigOptions {
  profile?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

/**
 * Load configuration from environment variables. Does not mutate process.env and
 * does not read `.env` (the CLI loads it explicitly before calling this).
 */
export function loadConfig(options: LoadConfigOptions = {}): VizpexConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const resolvePath = (value: string | undefined, fallback: string): string => {
    const raw = value && value.trim() !== '' ? value.trim() : fallback;
    return isAbsolute(raw) || raw.startsWith('~') ? expandHome(raw) : resolve(cwd, raw);
  };

  const profile = resolveProfile(options.profile, env);
  const adapterRaw = (env.VIZPEX_ADAPTER ?? 'local').trim().toLowerCase();
  if (adapterRaw !== 'local' && adapterRaw !== 'bridge') {
    throw new Error(`Invalid VIZPEX_ADAPTER "${adapterRaw}". Expected local or bridge.`);
  }

  return {
    version: readPackageVersion(),
    packageRoot: paths.root,
    profile,
    allowAdmin: boolEnv(env.VIZPEX_ALLOW_ADMIN, false),
    adapter: adapterRaw,
    projectStore: resolvePath(env.VIZPEX_PROJECT_STORE, '~/.vizpex-mcp/project.json'),
    stateDir: resolvePath(env.VIZPEX_STATE_DIR, '~/.vizpex-mcp'),
    bridgeUrl: (env.VIZPEX_EDITOR_BRIDGE_URL ?? 'http://127.0.0.1:51847').replace(/\/+$/, ''),
    bridgeToken: env.VIZPEX_BRIDGE_TOKEN || undefined,
    assetRoot: resolvePath(env.VIZPEX_ASSET_ROOT, '~/VizpexAssets'),
    ffmpegPath: env.VIZPEX_FFMPEG?.trim() || 'ffmpeg',
    ffprobePath: env.VIZPEX_FFPROBE?.trim() || 'ffprobe',
    pythonPath: env.VIZPEX_PYTHON?.trim() || 'python3',
    ffmpegTimeoutMs: parseIntEnv(env.VIZPEX_FFMPEG_TIMEOUT_MS, 600_000, 1_000, 3_600_000),
    remotionStudioUrl: env.VIZPEX_REMOTION_STUDIO_URL?.trim() || undefined,
    browserExecutable: env.VIZPEX_BROWSER_EXECUTABLE?.trim() || undefined,
    defaultPreset: env.VIZPEX_DEFAULT_PRESET?.trim() || 'social.reels_tiktok_shorts',
    httpHost: env.VIZPEX_HTTP_HOST?.trim() || '127.0.0.1',
    httpPort: parseIntEnv(env.VIZPEX_HTTP_PORT, 8787, 0, 65_535),
    publicUrl: env.VIZPEX_PUBLIC_URL?.trim() || undefined,
    oauthPassword: env.VIZPEX_OAUTH_PASSWORD || undefined,
    oauthAutoApprove: boolEnv(env.VIZPEX_OAUTH_AUTO_APPROVE, false),
    oauthAccessTokenTtlSec: parseIntEnv(env.VIZPEX_OAUTH_ACCESS_TOKEN_TTL_SEC, 3600, 60, 86_400),
    oauthRefreshTokenTtlSec: parseIntEnv(env.VIZPEX_OAUTH_REFRESH_TOKEN_TTL_SEC, 2_592_000, 300, 31_536_000),
    whisper: {
      model: env.VIZPEX_WHISPER_MODEL?.trim() || 'base',
      device: env.VIZPEX_WHISPER_DEVICE?.trim() || 'auto',
      computeType: env.VIZPEX_WHISPER_COMPUTE_TYPE?.trim() || 'int8',
    },
    providers: {
      pexelsApiKey: env.PEXELS_API_KEY || undefined,
      pixabayApiKey: env.PIXABAY_API_KEY || undefined,
      freesoundApiKey: env.FREESOUND_API_KEY || undefined,
      unsplashAccessKey: env.UNSPLASH_ACCESS_KEY || undefined,
    },
  };
}
