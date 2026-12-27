import React from 'react';
import { Composition } from 'remotion';
import { HookAndCTACard } from './components/HookAndCTACard';
import { KineticCaptions } from './components/KineticCaptions';
import { LayeredSubjectScene } from './components/LayeredSubjectScene';
import { SpringCameraShowcase } from './compositions/SpringCameraShowcase';
import { makeStageCalculator } from './lib/stage';
import type {
  HookAndCTACardProps,
  KineticCaptionsProps,
  LayeredSubjectSceneProps,
  SpringCameraShowcaseProps,
} from './lib/types';

const HOOK_STAGE = { width: 1080, height: 1920, fps: 30, durationInFrames: 120 };
const CAPTIONS_STAGE = { width: 1080, height: 1920, fps: 30, durationInFrames: 270 };
const SUBJECT_STAGE = { width: 1080, height: 1920, fps: 30, durationInFrames: 150 };
const SHOWCASE_STAGE = { width: 1920, height: 1080, fps: 30, durationInFrames: 150 };

const hookDefaults: HookAndCTACardProps = {
  ...HOOK_STAGE,
  variant: 'hook',
  headline: 'MAKE EVERY FRAME COUNT',
  subline: 'Reference-matched pacing · spring typography · zero paid APIs',
  accentColor: '#FF3D81',
  secondaryColor: '#FFE45C',
};

const captionsDefaults: KineticCaptionsProps = {
  ...CAPTIONS_STAGE,
  cues: [
    { start_sec: 0.3, end_sec: 2.1, text: 'Most videos lose viewers in the first three seconds' },
    { start_sec: 2.3, end_sec: 4.2, text: 'Kinetic captions lock every word to the beat' },
    { start_sec: 4.4, end_sec: 6.3, text: 'Punch in on the words that matter most', speaker: 'Maya' },
    { start_sec: 6.5, end_sec: 8.5, text: 'Then hand the render to Vizpex and ship it' },
  ],
  accentColor: '#FFE45C',
  secondaryColor: '#FF3D81',
  wordsPerPage: 3,
  maxWordsPerLine: 3,
  highlightMode: 'word',
  position: 'lower',
  variant: 'pill',
  safeTopRatio: 0.14,
  safeBottomRatio: 0.22,
  fontSize: 68,
  showProgress: true,
};

const subjectDefaults: LayeredSubjectSceneProps = {
  ...SUBJECT_STAGE,
  palette: ['#FF3D81', '#FFE45C', '#5B8CFF', '#22D3A6', '#0B0C10'],
  title: 'LAYERED SUBJECT',
  caption: 'Cutout hero · parallax rings · reference palette',
  kicker: 'LAYERED SUBJECT',
  showRings: true,
};

const showcaseDefaults: SpringCameraShowcaseProps = {
  ...SHOWCASE_STAGE,
  palette: ['#FF3D81', '#FFE45C', '#5B8CFF', '#22D3A6', '#0B0C10'],
  title: 'SPRING CAMERA RIG',
  debug: false,
};

/**
 * Root composition registry.
 *
 * Composition ids match the `composition.id` values emitted by the reference-clone
 * Phase B routing plan (src/workflows/refclone.ts):
 *   HookAndCTACard (variant hook | cta), KineticCaptions, LayeredSubjectScene
 * plus SpringCameraShowcase for previewing SpringCameraRig moves on their own.
 */
export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="HookAndCTACard"
        component={HookAndCTACard}
        durationInFrames={HOOK_STAGE.durationInFrames}
        fps={HOOK_STAGE.fps}
        width={HOOK_STAGE.width}
        height={HOOK_STAGE.height}
        defaultProps={hookDefaults}
        calculateMetadata={makeStageCalculator<HookAndCTACardProps>(HOOK_STAGE)}
      />
      <Composition
        id="KineticCaptions"
        component={KineticCaptions}
        durationInFrames={CAPTIONS_STAGE.durationInFrames}
        fps={CAPTIONS_STAGE.fps}
        width={CAPTIONS_STAGE.width}
        height={CAPTIONS_STAGE.height}
        defaultProps={captionsDefaults}
        calculateMetadata={makeStageCalculator<KineticCaptionsProps>(CAPTIONS_STAGE)}
      />
      <Composition
        id="LayeredSubjectScene"
        component={LayeredSubjectScene}
        durationInFrames={SUBJECT_STAGE.durationInFrames}
        fps={SUBJECT_STAGE.fps}
        width={SUBJECT_STAGE.width}
        height={SUBJECT_STAGE.height}
        defaultProps={subjectDefaults}
        calculateMetadata={makeStageCalculator<LayeredSubjectSceneProps>(SUBJECT_STAGE)}
      />
      <Composition
        id="SpringCameraShowcase"
        component={SpringCameraShowcase}
        durationInFrames={SHOWCASE_STAGE.durationInFrames}
        fps={SHOWCASE_STAGE.fps}
        width={SHOWCASE_STAGE.width}
        height={SHOWCASE_STAGE.height}
        defaultProps={showcaseDefaults}
        calculateMetadata={makeStageCalculator<SpringCameraShowcaseProps>(SHOWCASE_STAGE)}
      />
    </>
  );
};

export default RemotionRoot;
