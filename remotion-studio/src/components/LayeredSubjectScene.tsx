import React, { useMemo } from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion';
import { ramp, seededRandom, smoothSpring } from '../lib/anim';
import { resolveImageSrc } from '../lib/image';
import {
  clamp,
  FONT_STACK,
  hexToRgb,
  INK,
  MONO_STACK,
  mixHex,
  paletteOrDefault,
  readableInk,
  safeInsets,
  stageScale,
  withAlpha,
} from '../lib/theme';
import type { LayeredSubjectSceneProps } from '../lib/types';
import { ParallaxLayer, SpringCameraRig } from './SpringCameraRig';

interface SubjectLayout {
  centerX: number;
  centerY: number;
  boxWidth: number;
  boxHeight: number;
  portrait: boolean;
  square: boolean;
}

function subjectLayout(width: number, height: number, variant: LayeredSubjectSceneProps['variant']): SubjectLayout {
  const ratio = height / Math.max(1, width);
  const square = variant === 'square' || (variant === undefined && Math.abs(ratio - 1) <= 0.06);
  const portrait = variant === 'portrait' || (variant === undefined && ratio > 1.08);
  if (portrait) {
    return {
      centerX: width * 0.5,
      centerY: height * 0.385,
      boxWidth: width * 0.86,
      boxHeight: height * 0.54,
      portrait: true,
      square: false,
    };
  }
  if (square) {
    return {
      centerX: width * 0.5,
      centerY: height * 0.42,
      boxWidth: width * 0.72,
      boxHeight: height * 0.62,
      portrait: false,
      square: true,
    };
  }
  return {
    centerX: width * 0.69,
    centerY: height * 0.5,
    boxWidth: width * 0.44,
    boxHeight: height * 0.86,
    portrait: false,
    square: false,
  };
}

/** Stylized procedural portrait used when no cutout PNG is supplied. */
const ProceduralSubject: React.FC<{ palette: string[]; scale: number; frame: number; fps: number }> = ({
  palette,
  scale,
  frame,
  fps,
}) => {
  const accent = palette[0] ?? '#FF3D81';
  const secondary = palette[1] ?? '#FFE45C';
  const cool = palette[2] ?? '#5B8CFF';
  const light = palette[3] ?? '#F7F5EF';
  const t = frame / Math.max(1, fps);
  const breathe = Math.sin(t * 1.6) * 0.012;

  return (
    <svg
      viewBox="0 0 600 780"
      width="100%"
      height="100%"
      style={{ overflow: 'visible', transform: `scale(${(1 + breathe).toFixed(4)})`, transformOrigin: '50% 70%' }}
    >
      <defs>
        <linearGradient id="vz-body" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={accent} />
          <stop offset="58%" stopColor={mixHex(accent, cool, 0.65)} />
          <stop offset="100%" stopColor={mixHex(cool, '#05060B', 0.35)} />
        </linearGradient>
        <linearGradient id="vz-head" x1="0.15" y1="0" x2="0.9" y2="1">
          <stop offset="0%" stopColor={mixHex(light, secondary, 0.25)} />
          <stop offset="55%" stopColor={light} />
          <stop offset="100%" stopColor={mixHex(light, accent, 0.38)} />
        </linearGradient>
        <linearGradient id="vz-rim" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={secondary} stopOpacity="1" />
          <stop offset="100%" stopColor={secondary} stopOpacity="0" />
        </linearGradient>
        <radialGradient id="vz-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.55" />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </radialGradient>
        <filter id="vz-soft" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="26" />
        </filter>
      </defs>

      {/* Halo */}
      <ellipse cx="300" cy="420" rx="270" ry="310" fill="url(#vz-glow)" />

      {/* Shoulders / torso */}
      <path
        d="M52 780 C62 640 128 560 232 532 L368 532 C472 560 538 640 548 780 Z"
        fill="url(#vz-body)"
      />
      {/* Collar highlight */}
      <path d="M232 532 C258 566 342 566 368 532 L332 552 C312 566 288 566 268 552 Z" fill={withAlpha('#FFFFFF', 0.35)} />
      {/* Shoulder rim light */}
      <path
        d="M62 742 C74 640 130 572 214 544"
        fill="none"
        stroke={secondary}
        strokeWidth="10"
        strokeLinecap="round"
        opacity="0.85"
      />
      {/* Neck */}
      <rect x="252" y="452" width="96" height="112" rx="44" fill={mixHex(light, accent, 0.32)} />
      {/* Head */}
      <ellipse cx="300" cy="314" rx="146" ry="166" fill="url(#vz-head)" />
      {/* Hair cap */}
      <path
        d="M158 286 C162 168 230 118 306 118 C390 118 446 178 444 288 C414 232 366 208 300 208 C246 208 194 234 158 286 Z"
        fill={mixHex(INK, cool, 0.22)}
      />
      {/* Ear hints */}
      <ellipse cx="154" cy="330" rx="18" ry="30" fill={mixHex(light, accent, 0.3)} />
      <ellipse cx="446" cy="330" rx="18" ry="30" fill={mixHex(light, accent, 0.3)} />
      {/* Glasses bar */}
      <rect x="206" y="292" width="188" height="34" rx="17" fill={INK} opacity="0.88" />
      <rect x="230" y="301" width="58" height="16" rx="8" fill={withAlpha(secondary, 0.85, secondary)} />
      <rect x="312" y="301" width="58" height="16" rx="8" fill={withAlpha(secondary, 0.85, secondary)} />
      <rect x="288" y="304" width="24" height="10" rx="5" fill={INK} opacity="0.88" />
      {/* Smile */}
      <path d="M258 404 C286 434 322 434 348 402" fill="none" stroke={mixHex(INK, accent, 0.25)} strokeWidth="10" strokeLinecap="round" opacity="0.75" />
      {/* Chest badge */}
      <rect x="236" y="614" width="128" height="64" rx="32" fill={withAlpha('#05060B', 0.55)} stroke={withAlpha(secondary, 0.8, secondary)} strokeWidth="3" />
      <circle cx="270" cy="646" r="12" fill={secondary} />
      <rect x="294" y="632" width="50" height="10" rx="5" fill={withAlpha('#FFFFFF', 0.82)} />
      <rect x="294" y="650" width="34" height="10" rx="5" fill={withAlpha('#FFFFFF', 0.45)} />
      {/* Floating sparkles */}
      {[0, 1, 2, 3].map((i) => {
        const px = 88 + seededRandom(i, 5) * 424;
        const py = 90 + seededRandom(i, 9) * 220 + Math.sin(t * (1.1 + i * 0.2) + i) * 14;
        const size = 10 + seededRandom(i, 3) * 14;
        const color = [secondary, accent, cool, light][i] ?? secondary;
        return (
          <rect
            key={i}
            x={px}
            y={py}
            width={size}
            height={size}
            rx={size * 0.3}
            fill={color}
            opacity={0.75}
            transform={`rotate(${(t * 40 + i * 25).toFixed(2)} ${px + size / 2} ${py + size / 2})`}
          />
        );
      })}
      {/* Scale hint kept unused in render, referenced for consistent sizing in tests */}
      <desc>{`procedural subject rendered at ${scale.toFixed(2)}x`}</desc>
    </svg>
  );
};

/**
 * LayeredSubjectScene — parallax subject hero built for cutout PNGs (or a procedural
 * fallback portrait), ring/orbit background, palette chips and animated title lockup.
 */
export const LayeredSubjectScene: React.FC<LayeredSubjectSceneProps> = ({
  palette: paletteProp,
  title = 'SUBJECT STORY',
  caption,
  subjectImage,
  kicker = 'LAYERED SUBJECT',
  showRings = true,
  variant,
  width: widthProp,
  height: heightProp,
  fps: fpsProp,
  durationInFrames: durationProp,
}) => {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const width = widthProp && widthProp > 0 ? widthProp : config.width;
  const height = heightProp && heightProp > 0 ? heightProp : config.height;
  const fps = fpsProp && fpsProp > 0 ? fpsProp : config.fps;
  const duration = Math.max(1, durationProp && durationProp > 0 ? durationProp : config.durationInFrames);

  const palette = useMemo(() => paletteOrDefault(paletteProp, 5), [paletteProp]);
  const accent = palette[0] ?? '#FF3D81';
  const secondary = palette[1] ?? '#FFE45C';
  const cool = palette[2] ?? '#5B8CFF';
  const ink = palette[4] ?? '#0B0C10';

  const scale = stageScale(width, height);
  const layout = subjectLayout(width, height, variant);
  const insets = safeInsets(width, height);
  const t = frame / Math.max(1, fps);

  const keyframes = useMemo(
    () => [
      { frame: 0, x: 0, y: 0, scale: 1.0, rotation: 0, blur: 0 },
      { frame: Math.round(duration * 0.4), x: width * 0.016, y: -height * 0.014, scale: 1.07, rotation: -0.9, blur: 0.15 },
      { frame: Math.round(duration * 0.76), x: -width * 0.012, y: height * 0.01, scale: 1.045, rotation: 0.55, blur: 0.08 },
      { frame: Math.max(1, duration - 1), x: 0, y: 0, scale: 1.02, rotation: 0, blur: 0 },
    ],
    [duration, width, height],
  );

  const titleWords = title.trim().split(/\s+/).filter(Boolean);
  const longestWord = titleWords.reduce((max, word) => Math.max(max, word.length), 1);
  const textWidth = layout.portrait
    ? width - Math.max(insets.left, width * 0.055) - Math.max(insets.right, width * 0.09)
    : layout.square
      ? width - insets.left - insets.right
      : width * 0.5;
  const titleSize = clamp(Math.min(118 * scale, textWidth / (longestWord * 0.58)), 30, 180);
  const captionSize = clamp(30 * scale, 14, 48);

  const titleBlockStyle: React.CSSProperties = layout.portrait
    ? { left: Math.max(insets.left, Math.round(width * 0.055)), right: Math.max(insets.right, Math.round(width * 0.09)), bottom: insets.bottom + Math.round(height * 0.03) }
    : layout.square
      ? { left: insets.left + Math.round(width * 0.02), right: insets.right + Math.round(width * 0.02), bottom: insets.bottom + Math.round(height * 0.03) }
      : { left: insets.left + Math.round(width * 0.025), bottom: insets.bottom + Math.round(height * 0.02), width: textWidth };

  const imageSrc = resolveImageSrc(subjectImage);
  const floatY = Math.sin(t * 2 * Math.PI * 0.42) * 10 * scale;
  const floatRot = Math.sin(t * 2 * Math.PI * 0.3 + 0.6) * 1.1;
  const ringsSpin = t * 9;
  const swatches = palette.slice(0, 5);
  const chipIn = smoothSpring(frame, fps, Math.round(0.35 * fps));
  const paletteCardIn = smoothSpring(frame, fps, Math.round(0.55 * fps));

  return (
    <AbsoluteFill style={{ fontFamily: FONT_STACK, backgroundColor: '#05060B' }}>
      <SpringCameraRig
        keyframes={keyframes}
        damping={26}
        stiffness={72}
        mass={1}
        vignette={0.42}
        backgroundColor="#05060B"
      >
        {/* Layer 0 — deep background gradient + glow blobs */}
        <ParallaxLayer depth={0.2} zoomResponse={0.15}>
          <AbsoluteFill
            style={{
              inset: '-12%',
              background: `linear-gradient(160deg, ${mixHex(ink, cool, 0.3)} 0%, #05060B 52%, ${mixHex(ink, accent, 0.16)} 100%)`,
            }}
          />
          <div
            style={{
              position: 'absolute',
              width: '80%',
              aspectRatio: '1 / 1',
              left: `${-22 + Math.sin(t * 0.7) * 5}%`,
              top: `${-6 + Math.cos(t * 0.55) * 4}%`,
              borderRadius: '50%',
              background: `radial-gradient(circle at 45% 45%, ${withAlpha(accent, 0.5)} 0%, ${withAlpha(accent, 0.12)} 44%, rgba(0,0,0,0) 72%)`,
            }}
          />
          <div
            style={{
              position: 'absolute',
              width: '72%',
              aspectRatio: '1 / 1',
              right: `${-20 + Math.cos(t * 0.62) * 5}%`,
              bottom: '-8%',
              borderRadius: '50%',
              background: `radial-gradient(circle at 50% 50%, ${withAlpha(secondary, 0.36)} 0%, ${withAlpha(cool, 0.12)} 48%, rgba(0,0,0,0) 74%)`,
            }}
          />
        </ParallaxLayer>

        {/* Layer 0.5 — darkening scrim kept BEHIND the subject and title for readability */}
        <ParallaxLayer depth={0.3} zoomResponse={0.15}>
          {layout.portrait ? (
            <div
              style={{
                position: 'absolute',
                left: '-15%',
                right: '-15%',
                bottom: '-15%',
                height: '70%',
                background: 'linear-gradient(180deg, rgba(5,6,11,0) 0%, rgba(5,6,11,0.82) 42%, rgba(5,6,11,0.97) 100%)',
              }}
            />
          ) : (
            <div
              style={{
                position: 'absolute',
                inset: '-12%',
                background: 'linear-gradient(90deg, rgba(5,6,11,0.92) 0%, rgba(5,6,11,0.7) 34%, rgba(5,6,11,0.12) 60%, rgba(5,6,11,0) 72%)',
              }}
            />
          )}
        </ParallaxLayer>

        {/* Layer 1 — dot grid */}
        <ParallaxLayer depth={0.45} zoomResponse={0.25}>
          <AbsoluteFill
            style={{
              inset: '-12%',
              backgroundImage: 'radial-gradient(rgba(255,255,255,0.13) 1.6px, rgba(0,0,0,0) 1.8px)',
              backgroundSize: `${Math.round(46 * scale)}px ${Math.round(46 * scale)}px`,
              opacity: 0.5,
              maskImage: 'radial-gradient(ellipse at 50% 45%, black 0%, rgba(0,0,0,0.35) 55%, transparent 88%)',
              WebkitMaskImage: 'radial-gradient(ellipse at 50% 45%, black 0%, rgba(0,0,0,0.35) 55%, transparent 88%)',
            }}
          />
        </ParallaxLayer>

        {/* Layer 2 — orbit rings centred on the subject */}
        {showRings ? (
          <ParallaxLayer depth={0.75} zoomResponse={0.35}>
            <svg
              width={width * 1.3}
              height={height * 1.3}
              viewBox={`0 0 ${width * 1.3} ${height * 1.3}`}
              style={{ position: 'absolute', left: -width * 0.15, top: -height * 0.15, overflow: 'visible' }}
            >
              <g transform={`translate(${width * 0.65} ${height * 0.65})`}>
                <g transform={`rotate(${(ringsSpin * 0.6).toFixed(2)})`}>
                  <circle r={layout.boxWidth * 0.62} fill="none" stroke={withAlpha('#FFFFFF', 0.14)} strokeWidth={2} />
                  <circle
                    r={layout.boxWidth * 0.62}
                    fill="none"
                    stroke={accent}
                    strokeWidth={4}
                    strokeLinecap="round"
                    strokeDasharray={`${layout.boxWidth * 0.9} ${layout.boxWidth * 3.2}`}
                  />
                </g>
                <g transform={`rotate(${(-ringsSpin * 0.45).toFixed(2)})`}>
                  <circle
                    r={layout.boxWidth * 0.78}
                    fill="none"
                    stroke={withAlpha(secondary, 0.55, secondary)}
                    strokeWidth={3}
                    strokeDasharray="4 22"
                    strokeLinecap="round"
                  />
                </g>
                <g transform={`rotate(${(ringsSpin * 0.3).toFixed(2)})`}>
                  <circle r={layout.boxWidth * 0.95} fill="none" stroke={withAlpha('#FFFFFF', 0.09)} strokeWidth={2} />
                  <circle cx={layout.boxWidth * 0.95} cy={0} r={9} fill={secondary} />
                  <circle cx={-layout.boxWidth * 0.67} cy={layout.boxWidth * 0.67} r={6} fill={accent} />
                </g>
                <circle r={layout.boxWidth * 0.5} fill={withAlpha(accent, 0.1)} />
              </g>
            </svg>
          </ParallaxLayer>
        ) : null}

        {/* Layer 3 — subject plane */}
        <ParallaxLayer depth={1}>
          <div
            style={{
              position: 'absolute',
              left: layout.centerX - layout.boxWidth / 2,
              top: layout.centerY - layout.boxHeight / 2,
              width: layout.boxWidth,
              height: layout.boxHeight,
              transform: `translate3d(0, ${(floatY * 0.4).toFixed(2)}px, 0) rotate(${(floatRot * 0.35).toFixed(3)}deg)`,
            }}
          >
            {imageSrc ? (
              <Img
                src={imageSrc}
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  transform: `translate3d(0, ${floatY.toFixed(2)}px, 0) rotate(${floatRot.toFixed(3)}deg) scale(1.02)`,
                  filter: `drop-shadow(0 ${Math.round(34 * scale)}px ${Math.round(46 * scale)}px rgba(0,0,0,0.6)) drop-shadow(0 0 ${Math.round(38 * scale)}px ${withAlpha(accent, 0.3)})`,
                }}
              />
            ) : (
              <ProceduralSubject palette={palette} scale={scale} frame={frame} fps={fps} />
            )}
          </div>

          {/* Floating glass chip (top-right in portrait, top-left of stage in landscape) */}
          <div
            style={{
              position: 'absolute',
              left: layout.portrait ? width - insets.right - Math.round(width * 0.02) - Math.round(width * 0.34) : width * 0.53,
              top: insets.top + Math.round(height * 0.03),
              display: 'flex',
              alignItems: 'center',
              gap: Math.round(10 * scale),
              padding: `${Math.round(12 * scale)}px ${Math.round(20 * scale)}px`,
              borderRadius: 999,
              background: 'rgba(8, 10, 18, 0.62)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.18)}`,
              color: '#F7F5EF',
              fontFamily: MONO_STACK,
              fontSize: Math.round(20 * scale),
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              opacity: clamp(chipIn * 1.2, 0, 1),
              transform: `translateY(${(1 - chipIn) * 24}px)`,
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: Math.round(10 * scale),
                height: Math.round(10 * scale),
                borderRadius: '50%',
                background: secondary,
                boxShadow: `0 0 ${Math.round(12 * scale)}px ${secondary}`,
              }}
            />
            Parallax · Live
          </div>

          {/* Palette swatch card */}
          <div
            style={{
              position: 'absolute',
              left: layout.portrait ? Math.max(insets.left, Math.round(width * 0.055)) : width * 0.54,
              top: layout.portrait ? height * 0.105 : layout.centerY - Math.round(height * 0.09),
              padding: `${Math.round(14 * scale)}px ${Math.round(18 * scale)}px`,
              borderRadius: Math.round(20 * scale),
              background: 'rgba(8, 10, 18, 0.62)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.16)}`,
              opacity: clamp(paletteCardIn * 1.2, 0, 1),
              transform: `translateX(${(1 - paletteCardIn) * -28}px)`,
              display: 'flex',
              flexDirection: 'column',
              gap: Math.round(10 * scale),
            }}
          >
            <div
              style={{
                fontFamily: MONO_STACK,
                fontSize: Math.round(17 * scale),
                letterSpacing: '0.16em',
                color: 'rgba(247,245,239,0.7)',
              }}
            >
              REF PALETTE
            </div>
            <div style={{ display: 'flex', gap: Math.round(8 * scale) }}>
              {swatches.map((colour, i) => (
                <div
                  key={`${colour}-${i}`}
                  style={{
                    width: Math.round(34 * scale),
                    height: Math.round(34 * scale),
                    borderRadius: Math.round(10 * scale),
                    background: colour,
                    boxShadow: `inset 0 0 0 1px ${withAlpha('#FFFFFF', 0.22)}`,
                  }}
                />
              ))}
            </div>
          </div>
        </ParallaxLayer>

        {/* Layer 4 — title lockup slightly ahead of the subject plane */}
        <ParallaxLayer depth={1.12}>
          <div style={{ position: 'absolute', ...titleBlockStyle }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: Math.round(10 * scale),
                padding: `${Math.round(8 * scale)}px ${Math.round(18 * scale)}px`,
                borderRadius: 999,
                background: withAlpha(accent, 0.16, accent),
                border: `1px solid ${withAlpha(accent, 0.55, accent)}`,
                color: readableInk(mixHex(accent, '#000000', 0.55), accent),
                fontFamily: MONO_STACK,
                fontSize: Math.round(20 * scale),
                fontWeight: 700,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                opacity: clamp(smoothSpring(frame, fps, Math.round(0.12 * fps)) * 1.3, 0, 1),
              }}
            >
              <span
                style={{
                  width: Math.round(9 * scale),
                  height: Math.round(9 * scale),
                  borderRadius: 2,
                  background: secondary,
                }}
              />
              {kicker}
            </div>

            <div
              style={{
                marginTop: Math.round(18 * scale),
                fontSize: titleSize,
                lineHeight: 0.94,
                fontWeight: 950,
                letterSpacing: '-0.035em',
                color: '#F7F5EF',
                textTransform: 'uppercase',
                textShadow: `0 ${Math.round(6 * scale)}px ${Math.round(34 * scale)}px rgba(0,0,0,0.6)`,
                maxWidth: textWidth,
              }}
            >
              {titleWords.map((word, i) => {
                const pop = smoothSpring(frame, fps, 3 + i * 3, Math.round(0.55 * fps));
                return (
                  <span
                    key={`${word}-${i}`}
                    style={{
                      display: 'inline-block',
                      marginRight: '0.22em',
                      opacity: clamp(pop * 1.5, 0, 1),
                      transform: `translateY(${(ramp(pop, 0, 1, 0.55, 0) * titleSize).toFixed(2)}px)`,
                    }}
                  >
                    {word}
                  </span>
                );
              })}
            </div>

            {caption ? (
              <div
                style={{
                  marginTop: Math.round(20 * scale),
                  display: 'flex',
                  alignItems: 'center',
                  gap: Math.round(14 * scale),
                  opacity: clamp(smoothSpring(frame, fps, Math.round(0.4 * fps)) * 1.2, 0, 1),
                }}
              >
                <span
                  style={{
                    width: Math.max(4, Math.round(6 * scale)),
                    height: Math.round(captionSize * 1.25),
                    borderRadius: 999,
                    background: `linear-gradient(180deg, ${secondary}, ${accent})`,
                  }}
                />
                <span
                  style={{
                    fontSize: captionSize,
                    fontWeight: 600,
                    letterSpacing: '0.01em',
                    color: 'rgba(247,245,239,0.86)',
                    textShadow: '0 2px 14px rgba(0,0,0,0.55)',
                  }}
                >
                  {caption}
                </span>
              </div>
            ) : null}
          </div>
        </ParallaxLayer>
      </SpringCameraRig>
    </AbsoluteFill>
  );
};

export default LayeredSubjectScene;
