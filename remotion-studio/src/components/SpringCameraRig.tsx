import React, { createContext, useContext, useMemo } from 'react';
import { AbsoluteFill, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { clamp, lerp, MONO_STACK } from '../lib/theme';
import { seededRandom, shakeEnvelope } from '../lib/anim';
import type { CameraKeyframe, CameraState, ParallaxLayerProps, SpringCameraRigProps } from '../lib/types';

export interface SpringCameraConfig {
  damping: number;
  stiffness: number;
  mass: number;
}

interface ResolvedPose {
  frame: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  blur: number;
  impact: boolean;
}

const NEUTRAL_POSE: ResolvedPose = { frame: 0, x: 0, y: 0, scale: 1, rotation: 0, blur: 0, impact: false };

const CameraContext = createContext<CameraState | null>(null);

/** Read the live camera state inside a SpringCameraRig (neutral when used outside one). */
export function useCameraState(): CameraState {
  return (
    useContext(CameraContext) ?? {
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
      blur: 0,
      progress: 0,
      segment: 0,
    }
  );
}

function normalizePoses(keyframes: CameraKeyframe[] | undefined): ResolvedPose[] {
  const list = (keyframes ?? [])
    .filter((kf) => kf && Number.isFinite(kf.frame))
    .map((kf, i) => ({ kf, i }))
    .sort((a, b) => a.kf.frame - b.kf.frame || a.i - b.i)
    .map(({ kf }) => ({
      frame: Math.max(0, kf.frame),
      x: Number.isFinite(kf.x) ? (kf.x as number) : 0,
      y: Number.isFinite(kf.y) ? (kf.y as number) : 0,
      scale: Number.isFinite(kf.scale) ? Math.max(0.05, kf.scale as number) : 1,
      rotation: Number.isFinite(kf.rotation) ? (kf.rotation as number) : 0,
      blur: clamp(Number.isFinite(kf.blur) ? (kf.blur as number) : 0, 0, 1),
      impact: true,
    }));

  const poses: ResolvedPose[] = [];
  const atZero = list.find((pose) => pose.frame === 0);
  if (atZero) {
    poses.push(atZero);
  } else {
    poses.push({ ...NEUTRAL_POSE });
  }
  for (const pose of list) {
    if (pose.frame > 0) poses.push(pose);
  }
  return poses;
}

/**
 * Pure camera pose solver. Each keyframe defines the pose the camera springs toward
 * starting at `keyframe.frame`, using one spring per segment so velocity does not
 * accumulate unbounded overshoot across long timelines. Exported for unit tests.
 */
export function computeCameraState(
  frame: number,
  fps: number,
  keyframes: CameraKeyframe[] | undefined,
  config: SpringCameraConfig,
  impactShake = 0,
): CameraState {
  const poses = normalizePoses(keyframes);
  if (poses.length === 1) {
    const only = poses[0] as ResolvedPose;
    return { x: only.x, y: only.y, scale: only.scale, rotation: only.rotation, blur: only.blur, progress: 1, segment: 0 };
  }

  let index = 0;
  for (let i = 1; i < poses.length; i += 1) {
    if ((poses[i] as ResolvedPose).frame <= frame) index = i;
    else break;
  }
  if (index === 0) {
    const first = poses[0] as ResolvedPose;
    return { x: first.x, y: first.y, scale: first.scale, rotation: first.rotation, blur: first.blur, progress: 0, segment: 0 };
  }

  const from = poses[index - 1] as ResolvedPose;
  const to = poses[index] as ResolvedPose;
  const localFrame = frame - to.frame;
  const raw = spring({
    frame: Math.max(0, localFrame),
    fps,
    config: { damping: config.damping, stiffness: config.stiffness, mass: config.mass },
  });
  // Allow spring overshoot above 1 for bounce, but never below 0.
  const progress = Math.max(0, raw);

  let x = lerp(from.x, to.x, progress);
  let y = lerp(from.y, to.y, progress);
  const scale = Math.max(0.05, lerp(from.scale, to.scale, progress));
  const rotation = lerp(from.rotation, to.rotation, progress);
  // Directional blur is transient: it peaks mid-travel and is zero once the spring settles.
  const travel = Math.sin(clamp(progress, 0, 1) * Math.PI);
  const blur = travel * Math.max(from.blur, to.blur);

  if (impactShake > 0) {
    const strength = clamp(impactShake, 0, 3) * 16;
    for (let i = 1; i <= index; i += 1) {
      const pose = poses[i] as ResolvedPose;
      if (frame < pose.frame) continue;
      const env = shakeEnvelope(frame, pose.frame, 7);
      if (env < 0.001) continue;
      x += (seededRandom(i, 11) * 2 - 1) * strength * env;
      y += (seededRandom(i, 23) * 2 - 1) * strength * env;
    }
  }

  return { x, y, scale, rotation, blur, progress, segment: index };
}

/**
 * SpringCameraRig — a spring-driven 2.5D virtual camera.
 *
 * Children fill the camera viewport and are moved as one plane; wrap content in
 * `ParallaxLayer` to give layers depth. `overlay` is not moved by the camera and is
 * ideal for HUDs, progress bars, handles or fixed badges.
 */
export const SpringCameraRig: React.FC<SpringCameraRigProps> = ({
  keyframes,
  damping = 18,
  stiffness = 120,
  mass = 0.9,
  impactShake = 0,
  vignette = 0.35,
  backgroundColor = '#07080C',
  className,
  style,
  children,
  overlay,
  debug = false,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const config = useMemo<SpringCameraConfig>(() => ({ damping, stiffness, mass }), [damping, stiffness, mass]);
  const state = useMemo(
    () => computeCameraState(frame, fps, keyframes, config, impactShake),
    [frame, fps, keyframes, config, impactShake],
  );

  const translateX = -state.x;
  const translateY = -state.y;
  const blurPx = state.blur * 14;
  const transform = `translate3d(${translateX.toFixed(3)}px, ${translateY.toFixed(3)}px, 0) scale(${state.scale.toFixed(5)}) rotate(${state.rotation.toFixed(4)}deg)`;

  const vig = clamp(vignette, 0, 1) * clamp(0.55 + (state.scale - 1) * 0.45, 0, 1);
  const debugInk = '#7CFFB2';

  return (
    <CameraContext.Provider value={state}>
      <div
        className={className}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          overflow: 'hidden',
          backgroundColor,
          ...style,
        }}
      >
        <AbsoluteFill
          style={{
            transform,
            transformOrigin: '50% 50%',
            filter: blurPx > 0.05 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
            willChange: 'transform, filter',
          }}
        >
          {children}
        </AbsoluteFill>

        {vig > 0.001 ? (
          <AbsoluteFill
            style={{
              pointerEvents: 'none',
              background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 42%, rgba(0,0,0,${(vig * 0.85).toFixed(3)}) 100%)`,
            }}
          />
        ) : null}

        {overlay ? <AbsoluteFill style={{ pointerEvents: 'none' }}>{overlay}</AbsoluteFill> : null}

        {debug ? (
          <div
            style={{
              position: 'absolute',
              left: 24,
              top: 24,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(4, 6, 10, 0.78)',
              border: '1px solid rgba(124, 255, 178, 0.35)',
              color: debugInk,
              fontFamily: MONO_STACK,
              fontSize: 18,
              lineHeight: 1.45,
              letterSpacing: 0.2,
            }}
          >
            <div>cam.segment {state.segment}</div>
            <div>cam.x {state.x.toFixed(1)} cam.y {state.y.toFixed(1)}</div>
            <div>cam.scale {state.scale.toFixed(3)} rot {state.rotation.toFixed(2)}°</div>
            <div>cam.progress {state.progress.toFixed(3)}</div>
          </div>
        ) : null}
      </div>
    </CameraContext.Provider>
  );
};

/**
 * A depth-aware layer inside SpringCameraRig.
 * depth 0 = infinitely far (no translation or zoom), 1 = main plane, >1 = foreground
 * that travels further than the base plane (classic parallax).
 */
export const ParallaxLayer: React.FC<ParallaxLayerProps> = ({
  depth = 1,
  zoomResponse = 0,
  className,
  style,
  children,
}) => {
  const state = useCameraState();
  const d = clamp(Number.isFinite(depth) ? depth : 1, 0, 4);
  const zr = clamp(Number.isFinite(zoomResponse) ? zoomResponse : 0, -0.9, 2);
  const tx = state.x * d;
  const ty = state.y * d;
  const desiredScale = 1 + (state.scale - 1) * d * (1 + zr);
  const localScale = state.scale > 0.001 ? desiredScale / state.scale : 1;
  const transform = `translate3d(${tx.toFixed(3)}px, ${ty.toFixed(3)}px, 0) scale(${localScale.toFixed(5)})`;

  return (
    <div
      className={className}
      style={{
        position: 'absolute',
        inset: 0,
        transform,
        transformOrigin: '50% 50%',
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export default SpringCameraRig;
