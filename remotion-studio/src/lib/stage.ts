import type { CalculateMetadataFunction } from 'remotion';
import { clamp } from './theme';

export interface StageFields {
  width?: number;
  height?: number;
  fps?: number;
  durationInFrames?: number;
  [key: string]: unknown;
}

export interface ResolvedStage {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
}

/** Coerce user/routing-provided stage fields into safe Remotion metadata values. */
export function resolveStage(input: StageFields | undefined, fallback: ResolvedStage): ResolvedStage {
  const width = Number.isFinite(input?.width) ? Math.round(clamp(Number(input?.width), 16, 8192)) : fallback.width;
  const height = Number.isFinite(input?.height) ? Math.round(clamp(Number(input?.height), 16, 8192)) : fallback.height;
  const fps = Number.isFinite(input?.fps) ? clamp(Number(input?.fps), 1, 120) : fallback.fps;
  const durationInFrames = Number.isFinite(input?.durationInFrames)
    ? Math.round(clamp(Number(input?.durationInFrames), 1, 120 * 60 * 10))
    : fallback.durationInFrames;
  return { width, height, fps, durationInFrames };
}

/**
 * Build a `calculateMetadata` handler so inputProps can drive stage size, fps and length
 * (this is how the reference-clone render queue passes `{width, height, fps, durationInFrames}`),
 * while still falling back to the composition defaults in the Studio.
 */
export function makeStageCalculator<T extends StageFields>(fallback: ResolvedStage): CalculateMetadataFunction<T> {
  return ({ props }) => {
    const stage = resolveStage(props, fallback);
    return {
      durationInFrames: stage.durationInFrames,
      fps: stage.fps,
      width: stage.width,
      height: stage.height,
    };
  };
}
