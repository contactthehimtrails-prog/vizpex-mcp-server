import React from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion';
import { fadeInOut, popSpring, ramp, snapSpring, smoothSpring } from '../lib/anim';
import { resolveImageSrc } from '../lib/image';
import {
  clamp,
  FONT_STACK,
  INK,
  lerp,
  mixHex,
  MONO_STACK,
  readableInk,
  safeInsets,
  stageScale,
  withAlpha,
} from '../lib/theme';
import type { HookAndCTACardProps } from '../lib/types';

const DEFAULT_ACCENT = '#FF3D81';
const DEFAULT_SECONDARY = '#FFE45C';

const ArrowGlyph: React.FC<{ size: number; color: string; strokeWidth?: number }> = ({ size, color, strokeWidth = 8 }) => (
  <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M9 24H38" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    <path d="M26 11L39 24L26 37" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const BrandMark: React.FC<{ scale: number; color?: string; align?: 'flex-start' | 'center' }> = ({
  scale,
  color = 'rgba(247,245,239,0.72)',
  align = 'center',
}) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: align,
      gap: Math.round(10 * scale),
      color,
      fontFamily: MONO_STACK,
      fontSize: Math.round(20 * scale),
      fontWeight: 700,
      letterSpacing: '0.34em',
      textTransform: 'uppercase',
    }}
  >
    <svg width={Math.round(22 * scale)} height={Math.round(22 * scale)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 1.5L14.9 9.1L22.5 12L14.9 14.9L12 22.5L9.1 14.9L1.5 12L9.1 9.1L12 1.5Z" fill="currentColor" />
    </svg>
    VIZPEX
  </div>
);

function CardBackground({
  accent,
  secondary,
  frame,
  fps,
  backgroundImage,
}: {
  accent: string;
  secondary: string;
  frame: number;
  fps: number;
  backgroundImage?: string;
}) {
  const t = frame / Math.max(1, fps);
  const imageSrc = resolveImageSrc(backgroundImage);
  return (
    <AbsoluteFill style={{ backgroundColor: '#05060B', overflow: 'hidden' }}>
      {imageSrc ? (
        <Img src={imageSrc} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : null}
      <AbsoluteFill
        style={{
          background: imageSrc
            ? 'linear-gradient(180deg, rgba(5,6,11,0.55) 0%, rgba(5,6,11,0.72) 55%, rgba(5,6,11,0.92) 100%)'
            : `linear-gradient(150deg, ${mixHex(INK, accent, 0.28)} 0%, #0A0B14 46%, ${mixHex(INK, secondary, 0.2)} 100%)`,
        }}
      />
      {/* Rotating conic glow */}
      <div
        style={{
          position: 'absolute',
          width: '130%',
          aspectRatio: '1 / 1',
          left: '-15%',
          top: '4%',
          borderRadius: '50%',
          background: `conic-gradient(from ${(t * 28).toFixed(2)}deg, ${withAlpha(accent, 0.65)} 0deg, rgba(0,0,0,0) 92deg, ${withAlpha(secondary, 0.58)} 190deg, rgba(0,0,0,0) 290deg, ${withAlpha(accent, 0.65)} 360deg)`,
          filter: 'blur(90px)',
          opacity: imageSrc ? 0.45 : 0.62,
        }}
      />
      {/* Diagonal speed lines */}
      <AbsoluteFill
        style={{
          backgroundImage: `repeating-linear-gradient(118deg, ${withAlpha('#FFFFFF', 0.05)} 0px, ${withAlpha('#FFFFFF', 0.05)} 2px, rgba(0,0,0,0) 2px, rgba(0,0,0,0) ${Math.round(54 + Math.sin(t * 0.8) * 6)}px)`,
        }}
      />
      {/* Vignette */}
      <AbsoluteFill
        style={{
          background: 'radial-gradient(ellipse at 50% 44%, rgba(0,0,0,0) 34%, rgba(0,0,0,0.62) 100%)',
        }}
      />
    </AbsoluteFill>
  );
}

/**
 * HookAndCTACard — spring-animated opening hook card and end-of-video CTA card.
 * Both variants respect the Reels/TikTok/Shorts safe area (top 14%, bottom 22%,
 * right 15% on portrait stages) and stay centred inside the remaining space.
 */
export const HookAndCTACard: React.FC<HookAndCTACardProps> = ({
  variant = 'hook',
  headline,
  subline,
  kicker,
  accentColor = DEFAULT_ACCENT,
  secondaryColor = DEFAULT_SECONDARY,
  handle,
  backgroundImage,
  ctaLabel = 'FOLLOW FOR MORE',
  hideBrandMark = false,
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
  const t = frame / Math.max(1, fps);

  const accent = accentColor || DEFAULT_ACCENT;
  const secondary = secondaryColor || DEFAULT_SECONDARY;
  const accentInk = readableInk(accent, accent);
  const scale = stageScale(width, height);
  const insets = safeInsets(width, height);
  const portrait = insets.portrait;
  const square = !portrait && Math.abs(height - width) <= width * 0.06;

  const safeWidth = Math.max(160, width - insets.left - insets.right);
  const words = headline.trim().split(/\s+/).filter(Boolean);
  const longestWord = words.reduce((max, word) => Math.max(max, word.length), 1);
  const headlineSize = clamp(Math.min(118 * scale, safeWidth / (longestWord * 0.58)), 30, 190);
  const isCta = variant === 'cta';
  const resolvedHandle = handle ?? subline ?? '@vizpex';
  const showSubline = Boolean(subline && subline !== resolvedHandle);
  const exitFade = fadeInOut(frame, duration, 0, Math.min(10, Math.max(2, Math.round(duration * 0.12))));
  const contentEnter = smoothSpring(frame, fps, 0, Math.round(0.5 * fps));

  /* ---------------------------------------------------------------------- */
  /* CTA                                                                     */
  /* ---------------------------------------------------------------------- */
  if (isCta) {
    const badgeSize = Math.round(Math.min(safeWidth * 0.42, height * (portrait ? 0.2 : 0.3)));
    const badgePop = snapSpring(frame, fps, 2, Math.round(0.6 * fps));
    const ringPop = smoothSpring(frame, fps, 8, Math.round(0.7 * fps));
    const headlinePop = smoothSpring(frame, fps, Math.round(0.2 * fps), Math.round(0.55 * fps));
    const buttonPop = snapSpring(frame, fps, Math.round(0.42 * fps), Math.round(0.55 * fps));
    const pulse = (t * 0.72) % 1;
    const buttonPulse = 1 + Math.sin(t * 2 * Math.PI * 0.85) * 0.022;
    const spin = t * 42;
    const kickerText = kicker ?? (portrait ? 'ONE TAP' : 'BEFORE YOU GO');
    const buttonColor = secondary;
    const buttonInk = readableInk(buttonColor, secondary);

    return (
      <AbsoluteFill style={{ fontFamily: FONT_STACK, backgroundColor: '#05060B' }}>
        <CardBackground accent={accent} secondary={secondary} frame={frame} fps={fps} backgroundImage={backgroundImage} />

        <div
          style={{
            position: 'absolute',
            left: insets.left,
            right: insets.right,
            top: insets.top,
            bottom: insets.bottom,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            opacity: exitFade,
          }}
        >
          {/* Kicker chip */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: Math.round(10 * scale),
              padding: `${Math.round(8 * scale)}px ${Math.round(20 * scale)}px`,
              borderRadius: 999,
              background: 'rgba(8,10,18,0.64)',
              border: `1px solid ${withAlpha(accent, 0.55, accent)}`,
              color: '#F7F5EF',
              fontFamily: MONO_STACK,
              fontSize: Math.round(22 * scale),
              fontWeight: 700,
              letterSpacing: '0.18em',
              textTransform: 'uppercase',
              opacity: clamp(contentEnter * 1.4, 0, 1),
              transform: `translateY(${(1 - contentEnter) * 18}px)`,
            }}
          >
            <span
              style={{
                width: Math.round(10 * scale),
                height: Math.round(10 * scale),
                borderRadius: '50%',
                background: accent,
                boxShadow: `0 0 ${Math.round(14 * scale)}px ${accent}`,
              }}
            />
            {kickerText}
          </div>

          {/* Big follow badge with orbiting ring + pulse */}
          <div
            style={{
              position: 'relative',
              width: badgeSize,
              height: badgeSize,
              marginTop: Math.round(30 * scale),
              marginBottom: Math.round(26 * scale),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {[0, 1].map((ringIndex) => {
              const localPulse = (pulse + ringIndex * 0.5) % 1;
              return (
                <div
                  key={ringIndex}
                  style={{
                    position: 'absolute',
                    inset: -Math.round(badgeSize * (0.06 + localPulse * 0.24)),
                    borderRadius: '50%',
                    border: `${Math.max(2, Math.round(3 * scale))}px solid ${withAlpha(ringIndex === 0 ? accent : secondary, 0.55 * (1 - localPulse), accent)}`,
                    opacity: clamp(ringPop, 0, 1),
                  }}
                />
              );
            })}
            {/* Dashed rotating ring */}
            <svg
              width={badgeSize * 1.3}
              height={badgeSize * 1.3}
              viewBox="0 0 200 200"
              style={{ position: 'absolute', transform: `rotate(${spin.toFixed(2)}deg)`, opacity: clamp(ringPop, 0, 1) }}
              aria-hidden="true"
            >
              <circle cx="100" cy="100" r="90" fill="none" stroke={withAlpha('#FFFFFF', 0.35)} strokeWidth="2.4" strokeDasharray="3 13" strokeLinecap="round" />
            </svg>
            {/* Core badge */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${accent} 0%, ${secondary} 100%)`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transform: `scale(${(0.35 + 0.65 * badgePop).toFixed(4)}) rotate(${((1 - clamp(badgePop, 0, 1)) * -28).toFixed(2)}deg)`,
                boxShadow: `0 ${Math.round(badgeSize * 0.12)}px ${Math.round(badgeSize * 0.32)}px rgba(0,0,0,0.55), 0 0 ${Math.round(badgeSize * 0.3)}px ${withAlpha(accent, 0.5, accent)}, inset 0 ${Math.round(badgeSize * 0.03)}px 0 rgba(255,255,255,0.35)`,
                opacity: clamp(badgePop * 2, 0, 1),
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  inset: Math.round(badgeSize * 0.07),
                  borderRadius: '50%',
                  border: `${Math.max(2, Math.round(3 * scale))}px solid rgba(255,255,255,0.28)`,
                }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', color: accentInk, lineHeight: 1 }}>
                <span style={{ fontSize: Math.round(badgeSize * 0.13), fontWeight: 800, letterSpacing: '0.2em', opacity: 0.8 }}>
                  TAP TO
                </span>
                <span style={{ fontSize: Math.round(badgeSize * 0.2), fontWeight: 980, letterSpacing: '-0.02em', marginTop: Math.round(badgeSize * 0.025) }}>
                  FOLLOW
                </span>
              </div>
            </div>
          </div>

          {/* Headline */}
          <div
            style={{
              fontSize: headlineSize,
              lineHeight: 0.95,
              fontWeight: 980,
              letterSpacing: '-0.035em',
              textTransform: 'uppercase',
              color: '#F7F5EF',
              textShadow: '0 6px 34px rgba(0,0,0,0.55)',
              maxWidth: safeWidth,
              opacity: clamp(headlinePop * 1.4, 0, 1),
              transform: `translateY(${(1 - clamp(headlinePop, 0, 1.05)) * 46}px) scale(${lerp(0.92, 1, clamp(headlinePop, 0, 1.04)).toFixed(4)})`,
            }}
          >
            {words.map((word, i) => (
              <span key={`${word}-${i}`} style={{ display: 'inline-block', marginRight: '0.22em' }}>
                {i === words.length - 1 && words.length > 1 ? (
                  <span
                    style={{
                      background: `linear-gradient(100deg, ${accent}, ${secondary})`,
                      WebkitBackgroundClip: 'text',
                      backgroundClip: 'text',
                      color: 'transparent',
                    }}
                  >
                    {word}
                  </span>
                ) : (
                  word
                )}
              </span>
            ))}
          </div>

          {/* Handle pill */}
          <div
            style={{
              marginTop: Math.round(26 * scale),
              display: 'inline-flex',
              alignItems: 'center',
              gap: Math.round(14 * scale),
              padding: `${Math.round(12 * scale)}px ${Math.round(28 * scale)}px ${Math.round(12 * scale)}px ${Math.round(14 * scale)}px`,
              borderRadius: 999,
              background: 'rgba(8, 10, 18, 0.72)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.2)}`,
              opacity: clamp(headlinePop * 1.4, 0, 1),
              transform: `translateY(${(1 - clamp(headlinePop, 0, 1.05)) * 24}px)`,
            }}
          >
            <span
              style={{
                width: Math.round(48 * scale),
                height: Math.round(48 * scale),
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${secondary}, ${accent})`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: accentInk,
                fontSize: Math.round(22 * scale),
                fontWeight: 950,
              }}
            >
              {resolvedHandle.replace(/^@/, '').slice(0, 2).toUpperCase() || 'VX'}
            </span>
            <span
              style={{
                fontSize: Math.round(34 * scale),
                fontWeight: 800,
                letterSpacing: '-0.01em',
                color: '#F7F5EF',
              }}
            >
              {resolvedHandle.startsWith('@') ? resolvedHandle : `@${resolvedHandle}`}
            </span>
            <svg width={Math.round(30 * scale)} height={Math.round(30 * scale)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 2.5L14.6 9.4L21.5 12L14.6 14.6L12 21.5L9.4 14.6L2.5 12L9.4 9.4L12 2.5Z" fill={secondary} />
            </svg>
          </div>

          {/* CTA button */}
          <div
            style={{
              marginTop: Math.round(24 * scale),
              display: 'inline-flex',
              alignItems: 'center',
              gap: Math.round(14 * scale),
              padding: `${Math.round(20 * scale)}px ${Math.round(34 * scale)}px ${Math.round(20 * scale)}px ${Math.round(44 * scale)}px`,
              borderRadius: 999,
              background: `linear-gradient(100deg, ${buttonColor}, ${mixHex(buttonColor, '#FFFFFF', 0.28)})`,
              color: buttonInk,
              fontSize: Math.round(32 * scale),
              fontWeight: 950,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              transform: `translateY(${(1 - clamp(buttonPop, 0, 1.1)) * 40}px) scale(${(clamp(buttonPop, 0, 1.2) * buttonPulse).toFixed(4)})`,
              opacity: clamp(buttonPop * 1.6, 0, 1),
              boxShadow: `0 ${Math.round(16 * scale)}px ${Math.round(40 * scale)}px rgba(0,0,0,0.5), 0 0 ${Math.round(46 * scale)}px ${withAlpha(buttonColor, 0.4, buttonColor)}`,
              whiteSpace: 'nowrap',
            }}
          >
            {ctaLabel}
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: Math.round(52 * scale),
                height: Math.round(52 * scale),
                borderRadius: '50%',
                background: withAlpha(INK, 0.88),
                transform: `translateX(${(Math.sin(t * 2 * Math.PI * 0.9) * 0.5 + 0.5) * 7 * scale}px)`,
              }}
            >
              <ArrowGlyph size={Math.round(28 * scale)} color={buttonColor} strokeWidth={7} />
            </span>
          </div>

          {showSubline ? (
            <div
              style={{
                marginTop: Math.round(20 * scale),
                fontSize: Math.round(28 * scale),
                fontWeight: 600,
                color: 'rgba(247,245,239,0.76)',
                opacity: clamp(smoothSpring(frame, fps, Math.round(0.55 * fps)) * 1.3, 0, 1),
                maxWidth: safeWidth * 0.9,
              }}
            >
              {subline}
            </div>
          ) : null}

          {!hideBrandMark ? (
            <div style={{ position: 'absolute', bottom: Math.round(4 * scale) }}>
              <BrandMark scale={scale} />
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    );
  }

  /* ---------------------------------------------------------------------- */
  /* HOOK                                                                    */
  /* ---------------------------------------------------------------------- */
  const kickerPop = smoothSpring(frame, fps, 0, Math.round(0.45 * fps));
  const sublinePop = smoothSpring(frame, fps, Math.round(0.34 * fps), Math.round(0.55 * fps));
  const barPop = snapSpring(frame, fps, Math.round(0.28 * fps), Math.round(0.5 * fps));
  const kickerText = kicker ?? 'THE HOOK';
  const underlineSweep = ramp(frame, Math.round(0.3 * fps), Math.round(0.75 * fps), 0, 1);
  const arrowShift = Math.sin(t * 2 * Math.PI * 0.5) * 10 * scale;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_STACK, backgroundColor: '#05060B' }}>
      <CardBackground accent={accent} secondary={secondary} frame={frame} fps={fps} backgroundImage={backgroundImage} />

      {/* Large outlined play glyph in the background */}
      <div
        style={{
          position: 'absolute',
          right: portrait ? -Math.round(width * 0.16) : Math.round(width * 0.05),
          top: portrait ? Math.round(height * 0.12) : Math.round(height * 0.14),
          width: Math.round(Math.min(width, height) * 0.46),
          height: Math.round(Math.min(width, height) * 0.46),
          borderRadius: '50%',
          border: `${Math.max(2, Math.round(4 * scale))}px solid ${withAlpha(secondary, 0.24, secondary)}`,
          transform: `rotate(${(t * 16).toFixed(2)}deg) scale(${(1 + Math.sin(t * 1.3) * 0.03).toFixed(4)})`,
          opacity: 0.9,
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: '18%',
            borderRadius: '50%',
            border: `${Math.max(2, Math.round(3 * scale))}px dashed ${withAlpha(accent, 0.28, accent)}`,
          }}
        />
      </div>

      <div
        style={{
          position: 'absolute',
          left: insets.left,
          right: insets.right,
          top: insets.top,
          bottom: insets.bottom,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: portrait || square ? 'center' : 'flex-start',
          textAlign: portrait || square ? 'center' : 'left',
          opacity: exitFade,
        }}
      >
        {/* Kicker chip */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: Math.round(12 * scale),
            padding: `${Math.round(10 * scale)}px ${Math.round(22 * scale)}px`,
            borderRadius: 999,
            background: accent,
            color: accentInk,
            fontSize: Math.round(24 * scale),
            fontWeight: 900,
            letterSpacing: '0.16em',
            textTransform: 'uppercase',
            transform: `scale(${(0.6 + 0.4 * kickerPop).toFixed(4)}) rotate(-1.5deg)`,
            opacity: clamp(kickerPop * 1.8, 0, 1),
            boxShadow: `0 ${Math.round(10 * scale)}px 0 ${withAlpha('#000000', 0.35)}, 0 0 ${Math.round(36 * scale)}px ${withAlpha(accent, 0.45, accent)}`,
          }}
        >
          <span
            style={{
              width: Math.round(12 * scale),
              height: Math.round(12 * scale),
              borderRadius: '50%',
              background: accentInk,
            }}
          />
          {kickerText}
        </div>

        {/* Headline with per-word pop */}
        <div
          style={{
            marginTop: Math.round(30 * scale),
            maxWidth: safeWidth,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: portrait || square ? 'center' : 'flex-start',
            columnGap: Math.round(headlineSize * 0.24),
            rowGap: Math.round(headlineSize * 0.02),
            fontSize: headlineSize,
            lineHeight: 0.95,
            fontWeight: 980,
            letterSpacing: '-0.04em',
            textTransform: 'uppercase',
            color: '#F7F5EF',
            textShadow: '0 8px 40px rgba(0,0,0,0.55)',
          }}
        >
          {words.map((word, i) => {
            const pop = popSpring(frame, fps, 5 + i * 4);
            const isLast = i === words.length - 1 && words.length > 1;
            return (
              <span
                key={`${word}-${i}`}
                style={{
                  display: 'inline-block',
                  opacity: clamp(pop * 1.6, 0, 1),
                  transform: `translateY(${((1 - clamp(pop, 0, 1.15)) * 0.72 * headlineSize).toFixed(2)}px) scale(${(0.82 + 0.18 * pop).toFixed(4)}) rotate(${((1 - clamp(pop, 0, 1)) * (i % 2 === 0 ? -3 : 3)).toFixed(3)}deg)`,
                  transformOrigin: '50% 100%',
                }}
              >
                {isLast ? (
                  <span
                    style={{
                      background: `linear-gradient(100deg, ${secondary} 0%, ${accent} 90%)`,
                      WebkitBackgroundClip: 'text',
                      backgroundClip: 'text',
                      color: 'transparent',
                    }}
                  >
                    {word}
                  </span>
                ) : (
                  word
                )}
              </span>
            );
          })}
        </div>

        {/* Sweeping accent bar */}
        <div
          style={{
            marginTop: Math.round(30 * scale),
            width: Math.round(safeWidth * (portrait || square ? 0.52 : 0.34)),
            height: Math.max(6, Math.round(10 * scale)),
            borderRadius: 999,
            background: withAlpha('#FFFFFF', 0.12),
            overflow: 'hidden',
            transform: `scaleX(${clamp(barPop, 0, 1.05).toFixed(4)})`,
            transformOrigin: portrait || square ? '50% 50%' : '0% 50%',
          }}
        >
          <div
            style={{
              width: `${(underlineSweep * 100).toFixed(2)}%`,
              height: '100%',
              borderRadius: 999,
              background: `linear-gradient(90deg, ${accent}, ${secondary})`,
            }}
          />
        </div>

        {subline ? (
          <div
            style={{
              marginTop: Math.round(26 * scale),
              display: 'inline-flex',
              alignItems: 'center',
              gap: Math.round(14 * scale),
              fontSize: Math.round(32 * scale),
              lineHeight: 1.32,
              fontWeight: 600,
              color: 'rgba(247,245,239,0.84)',
              maxWidth: safeWidth * 0.94,
              opacity: clamp(sublinePop * 1.4, 0, 1),
              transform: `translateY(${(1 - clamp(sublinePop, 0, 1.05)) * 26}px)`,
            }}
          >
            <span style={{ display: 'inline-flex', transform: `translateX(${arrowShift.toFixed(2)}px)` }}>
              <ArrowGlyph size={Math.round(34 * scale)} color={secondary} strokeWidth={7} />
            </span>
            {subline}
          </div>
        ) : null}

        {!hideBrandMark ? (
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: Math.round(2 * scale),
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              opacity: clamp(smoothSpring(frame, fps, Math.round(0.5 * fps)) * 1.2, 0, 1),
            }}
          >
            <BrandMark scale={scale} align="flex-start" />
            <div
              style={{
                display: 'flex',
                gap: Math.round(8 * scale),
              }}
            >
              {[0, 1, 2, 3].map((dot) => {
                const on = Math.floor(t * 2) % 4 === dot;
                return (
                  <span
                    key={dot}
                    style={{
                      width: Math.round(10 * scale),
                      height: Math.round(10 * scale),
                      borderRadius: '50%',
                      background: on ? secondary : 'rgba(247,245,239,0.28)',
                    }}
                  />
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

export default HookAndCTACard;
