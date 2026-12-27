/**
 * Shared prop contracts for the Vizpex Remotion studio.
 *
 * The composition prop shapes match the `composition.props` objects emitted by
 * `buildRoutingPlan()` in src/workflows/refclone.ts so the refclone render queue
 * can be passed to Remotion unchanged (plus `width`, `height`, `fps` and
 * `durationInFrames`, which Remotion uses through `calculateMetadata`).
 */

import type { CSSProperties, ReactNode } from 'react';

export interface StageSize {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** Index signature lets stage props satisfy Remotion's Record<string, unknown> composition props. */
  [key: string]: unknown;
}

export interface CaptionCue {
  start_sec: number;
  end_sec: number;
  text: string;
  speaker?: string;
  /** Optional per-cue highlight override. */
  accentColor?: string;
}

export type CaptionPosition = 'lower' | 'center' | 'upper';

export type CaptionStyleVariant = 'pill' | 'block' | 'outline';

/* -------------------------------------------------------------------------- */
/* SpringCameraRig                                                            */
/* -------------------------------------------------------------------------- */

export interface CameraKeyframe {
  /** Absolute frame (within the rig timeline) at which this pose is reached. */
  frame: number;
  /** Horizontal offset in pixels (positive = camera looks right, content moves left). */
  x?: number;
  /** Vertical offset in pixels. */
  y?: number;
  /** Zoom factor (1 = neutral, >1 = push in). */
  scale?: number;
  /** Roll in degrees. */
  rotation?: number;
  /** Optional blur-zoom strength 0..1 applied while travelling to this pose. */
  blur?: number;
}

export interface CameraState {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  blur: number;
  /** Normalised progress (0..1) of the current transition. */
  progress: number;
  /** Index of the keyframe we are travelling toward (or the last one). */
  segment: number;
}

export interface SpringCameraRigProps {
  /** Optional total length of the rig timeline in frames (informational; keyframes drive the motion). */
  durationInFrames?: number;
  /** Camera poses sorted by frame. A neutral pose at frame 0 is implied. */
  keyframes?: CameraKeyframe[];
  damping?: number;
  stiffness?: number;
  mass?: number;
  /** Add a subtle deterministic impact shake when a keyframe is reached. */
  impactShake?: number;
  /** Vignette overlay that follows the zoom (0 disables). */
  vignette?: number;
  /** Background of the camera viewport. */
  backgroundColor?: string;
  /** Class name for the viewport (optional). */
  className?: string;
  style?: CSSProperties;
  /** Content moved by the camera. Use ParallaxLayer children for depth. */
  children?: ReactNode;
  /** Foreground content that is NOT moved by the camera (HUD, overlays). */
  overlay?: ReactNode;
  /** Show a small camera HUD (x, y, scale, rotation) for debugging. */
  debug?: boolean;
  [key: string]: unknown;
}

export interface ParallaxLayerProps {
  /** 0 = infinitely far (moves less), 1 = same plane as the camera, >1 = foreground. */
  depth?: number;
  /** Extra zoom response on top of the camera zoom (0..1). */
  zoomResponse?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/* -------------------------------------------------------------------------- */
/* KineticCaptions                                                            */
/* -------------------------------------------------------------------------- */

export interface KineticCaptionsProps extends StageSize {
  cues: CaptionCue[];
  accentColor?: string;
  secondaryColor?: string;
  /** Words shown per page (1-4, default 3 -> "1-3 words per line" for Reels). */
  wordsPerPage?: number;
  maxWordsPerLine?: number;
  highlightMode?: 'word' | 'line' | 'none';
  position?: CaptionPosition;
  variant?: CaptionStyleVariant;
  /** Ratio of height kept free at the top (Reels: 0.14). */
  safeTopRatio?: number;
  /** Ratio of height kept free at the bottom (Reels: 0.22). */
  safeBottomRatio?: number;
  /** Base font size in pixels at 1080px width (auto-scales with width). */
  fontSize?: number;
  showProgress?: boolean;
  /** Optional label shown above the captions (e.g. a hook or speaker badge). */
  label?: string;
  /** When true no backdrop is drawn by the wrapper composition. */
  transparentBackground?: boolean;
}

export interface CaptionWordTiming {
  text: string;
  /** Uppercase display text. */
  display: string;
  startSec: number;
  endSec: number;
  /** Global word index across the whole transcript. */
  index: number;
  speaker?: string;
}

export interface CaptionPage {
  index: number;
  startSec: number;
  endSec: number;
  words: CaptionWordTiming[];
  accentColor?: string;
  speaker?: string;
}

/* -------------------------------------------------------------------------- */
/* LayeredSubjectScene                                                        */
/* -------------------------------------------------------------------------- */

export interface LayeredSubjectSceneProps extends StageSize {
  /** Palette sampled from the reference (up to 5 hex colours). */
  palette?: string[];
  title?: string;
  caption?: string;
  /**
   * Optional cutout PNG (URL, data URI or staticFile name) rendered as the
   * hero subject with a drop shadow and gentle float. When omitted a crisp
   * procedural portrait silhouette is drawn instead.
   */
  subjectImage?: string;
  /** Badge text above the title (optional). */
  kicker?: string;
  /** Show the parallax grid/rings behind the subject. */
  showRings?: boolean;
  variant?: 'portrait' | 'landscape' | 'square';
}

/* -------------------------------------------------------------------------- */
/* HookAndCTACard                                                             */
/* -------------------------------------------------------------------------- */

export interface HookAndCTACardProps extends StageSize {
  variant?: 'hook' | 'cta';
  headline: string;
  subline?: string;
  /** Label chip shown above the headline (default depends on variant). */
  kicker?: string;
  accentColor?: string;
  secondaryColor?: string;
  /** CTA handle or button label (e.g. "@vizpex" or "FOLLOW FOR MORE"). */
  handle?: string;
  /** Optional background image (URL/data URI/staticFile name). */
  backgroundImage?: string;
  /** CTA button text (default "FOLLOW FOR MORE"). */
  ctaLabel?: string;
  /** Hide the small brand mark. */
  hideBrandMark?: boolean;
}

/* -------------------------------------------------------------------------- */
/* SpringCameraShowcase                                                       */
/* -------------------------------------------------------------------------- */

export interface SpringCameraShowcaseProps extends StageSize {
  palette?: string[];
  title?: string;
  /** Show the live camera HUD. */
  debug?: boolean;
}
