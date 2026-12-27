import React, { useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { findActivePage, paginateCues, popSpring, ramp, smoothSpring } from '../lib/anim';
import {
  clamp,
  FONT_STACK,
  lerp,
  paletteOrDefault,
  readableInk,
  safeInsets,
  stageScale,
  withAlpha,
} from '../lib/theme';
import type { CaptionPage, CaptionWordTiming, KineticCaptionsProps } from '../lib/types';

const DEFAULT_ACCENT = '#FFE45C';
const DEFAULT_SECONDARY = '#FF3D81';

function splitIntoLines(words: CaptionWordTiming[], maxPerLine: number): CaptionWordTiming[][] {
  const lines: CaptionWordTiming[][] = [];
  for (let i = 0; i < words.length; i += maxPerLine) {
    lines.push(words.slice(i, i + maxPerLine));
  }
  return lines;
}

function CaptionBackground({ accent, secondary, frame, fps }: { accent: string; secondary: string; frame: number; fps: number }) {
  const t = frame / Math.max(1, fps);
  const drift = (speed: number, phase: number): number => Math.sin(t * speed + phase);
  return (
    <AbsoluteFill style={{ backgroundColor: '#08090F', overflow: 'hidden' }}>
      <AbsoluteFill
        style={{
          background: `linear-gradient(155deg, #0E1020 0%, #08090F 46%, #05060A 100%)`,
        }}
      />
      <div
        style={{
          position: 'absolute',
          width: '78%',
          aspectRatio: '1 / 1',
          left: `${-18 + drift(0.5, 0) * 6}%`,
          top: `${8 + drift(0.4, 1.2) * 5}%`,
          borderRadius: '50%',
          background: `radial-gradient(circle at 40% 40%, ${withAlpha(accent, 0.42)} 0%, ${withAlpha(accent, 0.12)} 42%, rgba(0,0,0,0) 70%)`,
          filter: 'blur(10px)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          width: '70%',
          aspectRatio: '1 / 1',
          right: `${-16 + drift(0.45, 2.1) * 6}%`,
          bottom: `${-4 + drift(0.55, 0.6) * 4}%`,
          borderRadius: '50%',
          background: `radial-gradient(circle at 55% 45%, ${withAlpha(secondary, 0.4)} 0%, ${withAlpha(secondary, 0.1)} 45%, rgba(0,0,0,0) 72%)`,
          filter: 'blur(12px)',
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage:
            'repeating-linear-gradient(120deg, rgba(255,255,255,0.035) 0px, rgba(255,255,255,0.035) 1px, rgba(0,0,0,0) 1px, rgba(0,0,0,0) 38px)',
          opacity: 0.7,
        }}
      />
      <AbsoluteFill
        style={{
          background: 'radial-gradient(ellipse at 50% 42%, rgba(0,0,0,0) 30%, rgba(0,0,0,0.55) 100%)',
        }}
      />
    </AbsoluteFill>
  );
}

/**
 * KineticCaptions — animated word-by-word captions with punch-in springs.
 *
 * Defaults follow the social.reels_tiktok_shorts preset: 1–3 words per page,
 * with the top 14% and bottom 22% kept clear of text (and a 15% right rail
 * respected for horizontal insets) so platform UI never covers the words.
 */
export const KineticCaptions: React.FC<KineticCaptionsProps> = ({
  cues,
  accentColor = DEFAULT_ACCENT,
  secondaryColor = DEFAULT_SECONDARY,
  wordsPerPage = 3,
  maxWordsPerLine,
  highlightMode = 'word',
  position = 'lower',
  variant = 'pill',
  safeTopRatio = 0.14,
  safeBottomRatio = 0.22,
  fontSize = 68,
  showProgress = false,
  label,
  transparentBackground = false,
  width: widthProp,
  height: heightProp,
  fps: fpsProp,
}) => {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const width = widthProp && widthProp > 0 ? widthProp : config.width;
  const height = heightProp && heightProp > 0 ? heightProp : config.height;
  const fps = fpsProp && fpsProp > 0 ? fpsProp : config.fps;
  const time = frame / fps;

  const pages = useMemo(() => paginateCues(cues ?? [], wordsPerPage), [cues, wordsPerPage]);
  const activePage: CaptionPage | null = useMemo(() => findActivePage(pages, time, 0.05), [pages, time]);

  const insets = safeInsets(width, height);
  const topSafe = Math.round(height * clamp(safeTopRatio, 0, 0.4));
  const bottomSafe = Math.round(height * clamp(safeBottomRatio, 0, 0.45));
  const horizontalLeft = Math.max(insets.left, Math.round(width * 0.055));
  const horizontalRight = Math.max(insets.right, Math.round(width * (insets.portrait ? 0.12 : 0.07)));
  const contentWidth = Math.max(120, width - horizontalLeft - horizontalRight);
  const scale = stageScale(width, height);

  const palette = paletteOrDefault([accentColor, secondaryColor, '#5B8CFF']);
  const bgAccent = palette[0] ?? DEFAULT_ACCENT;
  const bgSecondary = palette[1] ?? DEFAULT_SECONDARY;

  const verticalStyle: React.CSSProperties =
    position === 'upper'
      ? { top: topSafe, alignItems: 'center' }
      : position === 'center'
        ? { top: topSafe, bottom: bottomSafe, justifyContent: 'center' }
        : { bottom: bottomSafe, alignItems: 'center' };

  if (!activePage) {
    return (
      <AbsoluteFill style={{ fontFamily: FONT_STACK }}>
        {transparentBackground ? null : <CaptionBackground accent={bgAccent} secondary={bgSecondary} frame={frame} fps={fps} />}
        {pages.length === 0 ? (
          <div
            style={{
              position: 'absolute',
              left: horizontalLeft,
              right: horizontalRight,
              bottom: bottomSafe,
              textAlign: 'center',
              color: 'rgba(255,255,255,0.28)',
              fontWeight: 800,
              fontSize: Math.round(34 * scale),
              letterSpacing: '0.22em',
              textTransform: 'uppercase',
            }}
          >
            No captions yet
          </div>
        ) : null}
      </AbsoluteFill>
    );
  }

  const perLine = Math.round(clamp(maxWordsPerLine ?? wordsPerPage ?? 3, 1, 6));
  const lines = splitIntoLines(activePage.words, perLine);

  // Fit the page on one line where possible, then let explicit lines wrap.
  const longestLineChars = Math.max(
    ...lines.map((line) => line.reduce((sum, word) => sum + word.display.length, 0) + Math.max(0, line.length - 1)),
  );
  const fitSize = contentWidth / (Math.max(4, longestLineChars) * 0.64);
  const fontSizePx = clamp(Math.min((fontSize ?? 68) * scale, fitSize), 20, 200);
  const accent = activePage.accentColor ?? accentColor ?? DEFAULT_ACCENT;
  const accentInk = readableInk(accent, accent);
  const pageStartFrame = activePage.startSec * fps;
  const pageEndFrame = activePage.endSec * fps;

  // Highlight target: last word whose start time has passed (so the final word holds until page changes).
  let activeWordIndex = 0;
  for (let i = 0; i < activePage.words.length; i += 1) {
    const word = activePage.words[i] as CaptionWordTiming;
    if (word.startSec <= time + 0.015) activeWordIndex = i;
  }

  const pageEnter = smoothSpring(frame, fps, pageStartFrame, Math.max(4, Math.round(0.4 * fps)));
  const exitFade = ramp(frame, pageEndFrame - 1.5, pageEndFrame + 1.5, 1, 0.0001);
  const progress = clamp(time / Math.max(0.001, config.durationInFrames / fps), 0, 1);
  const pageProgress = ramp(frame, activePage.startSec * fps, activePage.endSec * fps, 0, 1);

  const containerBackground =
    variant === 'pill' ? 'rgba(9, 10, 16, 0.78)' : variant === 'block' ? 'rgba(9, 10, 16, 0.5)' : 'transparent';
  const containerPadding =
    variant === 'pill'
      ? `${Math.round(fontSizePx * 0.34)}px ${Math.round(fontSizePx * 0.5)}px`
      : variant === 'block'
        ? `${Math.round(fontSizePx * 0.22)}px ${Math.round(fontSizePx * 0.2)}px`
        : `${Math.round(fontSizePx * 0.16)}px 0px`;

  const wordStyle = (word: CaptionWordTiming, wordIndex: number): React.CSSProperties => {
    // Every word on the active page is on screen together (1–3 words stay readable as a phrase);
    // words pop in with a 2-frame stagger when the page starts, and the word currently being
    // spoken gets a highlight fill plus a small spring bump at its own start time.
    const startFrame = pageStartFrame + wordIndex * 2;
    const pop = popSpring(frame, fps, startFrame);
    const visible = clamp(pop * 1.7, 0, 1);
    const isActive = highlightMode === 'word' && wordIndex === activeWordIndex;
    const isLineHighlight = highlightMode === 'line';
    const fillAccent = isActive || isLineHighlight;
    const baseColor = variant === 'outline' ? 'rgba(255,255,255,0.92)' : '#FFFFFF';
    const color = fillAccent ? (variant === 'outline' ? accent : accentInk) : baseColor;
    const backgroundColor =
      variant === 'outline'
        ? 'transparent'
        : fillAccent
          ? accent
          : variant === 'block'
            ? 'rgba(255,255,255,0.14)'
            : 'transparent';
    const weight = isActive ? 980 : 900;
    const activeBump = isActive ? popSpring(frame, fps, Math.max(pageStartFrame, word.startSec * fps)) : 0;
    const bumpScale = isActive ? 1 + clamp(activeBump, 0, 1.35) * 0.09 : 1;
    const offset = (1 - pop) * 0.42 + (isActive ? -0.05 : 0);
    const rotate = isActive ? -1.4 : 0;
    return {
      display: 'inline-block',
      color,
      backgroundColor,
      padding:
        variant === 'outline'
          ? '0.02em 0.04em'
          : `${Math.round(fontSizePx * 0.06)}px ${Math.round(fontSizePx * (variant === 'block' ? 0.16 : 0.13))}px`,
      borderRadius: variant === 'block' ? Math.round(fontSizePx * 0.12) : Math.round(fontSizePx * 0.22),
      fontWeight: weight,
      fontStyle: 'normal',
      lineHeight: 1.12,
      letterSpacing: '-0.025em',
      textTransform: 'uppercase',
      whiteSpace: 'nowrap',
      opacity: visible,
      transform: `translate3d(0, ${(offset * fontSizePx * 0.55).toFixed(2)}px, 0) scale(${((0.62 + 0.38 * pop) * bumpScale).toFixed(4)}) rotate(${rotate}deg)`,
      transformOrigin: '50% 80%',
      textShadow:
        variant === 'outline'
          ? `${Math.max(2, Math.round(fontSizePx * 0.045))}px ${Math.max(2, Math.round(fontSizePx * 0.05))}px 0 #07080D, 0 0 ${Math.round(fontSizePx * 0.14)}px rgba(0,0,0,0.65)`
          : isActive || variant === 'block'
            ? '0 2px 0 rgba(0,0,0,0.25)'
            : '0 2px 12px rgba(0,0,0,0.55)',
      textDecoration: variant === 'block' && isActive ? 'none' : undefined,
      boxShadow:
        variant === 'pill' && isActive
          ? `0 ${Math.round(fontSizePx * 0.09)}px 0 rgba(0,0,0,0.35), 0 0 ${Math.round(fontSizePx * 0.7)}px ${withAlpha(accent, 0.38, accent)}`
          : variant === 'block' && isActive
            ? `${Math.round(fontSizePx * 0.07)}px ${Math.round(fontSizePx * 0.07)}px 0 ${withAlpha('#000000', 0.55)}`
            : undefined,
      margin:
        variant === 'outline'
          ? '0 0.04em'
          : `0 ${Math.round(fontSizePx * 0.06)}px`,
    };
  };

  let cursor = 0;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_STACK }}>
      {transparentBackground ? null : <CaptionBackground accent={bgAccent} secondary={bgSecondary} frame={frame} fps={fps} />}

      <div
        style={{
          position: 'absolute',
          left: horizontalLeft,
          right: horizontalRight,
          display: 'flex',
          flexDirection: 'column',
          ...verticalStyle,
        }}
      >
        {label ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: Math.round(10 * scale),
              marginBottom: Math.round(18 * scale),
              padding: `${Math.round(8 * scale)}px ${Math.round(18 * scale)}px`,
              borderRadius: 999,
              background: 'rgba(8, 9, 15, 0.72)',
              border: `1px solid ${withAlpha(accent, 0.45, accent)}`,
              color: '#F7F5EF',
              fontSize: Math.round(24 * scale),
              fontWeight: 800,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              opacity: clamp(pageEnter * 1.4, 0, 1),
              transform: `translateY(${(1 - pageEnter) * 14}px)`,
            }}
          >
            <span
              style={{
                width: Math.round(12 * scale),
                height: Math.round(12 * scale),
                borderRadius: '50%',
                background: accent,
                boxShadow: `0 0 ${Math.round(14 * scale)}px ${withAlpha(accent, 0.9, accent)}`,
              }}
            />
            {label}
          </div>
        ) : null}

        <div
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: Math.round(fontSizePx * 0.12),
            maxWidth: '100%',
            padding: containerPadding,
            borderRadius: variant === 'pill' ? Math.round(fontSizePx * 0.46) : variant === 'block' ? Math.round(fontSizePx * 0.18) : 0,
            background: containerBackground,
            border: variant === 'pill' ? `2px solid ${withAlpha(accent, 0.3, accent)}` : undefined,
            boxShadow:
              variant === 'pill'
                ? `0 ${Math.round(fontSizePx * 0.28)}px ${Math.round(fontSizePx * 1.1)}px rgba(0,0,0,0.5)`
                : undefined,
            opacity: clamp(pageEnter * 1.5, 0, 1) * Math.max(0.0001, exitFade),
            transform: `translateY(${(1 - pageEnter) * 26}px) scale(${lerp(0.94, 1, clamp(pageEnter, 0, 1.05)).toFixed(4)})`,
          }}
        >
          {activePage.speaker ? (
            <div
              style={{
                position: 'absolute',
                top: Math.round(-16 * scale),
                left: Math.round(fontSizePx * 0.34),
                padding: `${Math.round(4 * scale)}px ${Math.round(14 * scale)}px`,
                borderRadius: 999,
                background: secondaryColor,
                color: readableInk(secondaryColor, DEFAULT_SECONDARY),
                fontSize: Math.round(20 * scale),
                fontWeight: 900,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
              }}
            >
              {activePage.speaker}
            </div>
          ) : null}

          {lines.map((line, lineIndex) => (
            <div
              key={`${activePage.index}-line-${lineIndex}`}
              style={{
                display: 'flex',
                flexDirection: 'row',
                flexWrap: 'nowrap',
                justifyContent: 'center',
                alignItems: 'baseline',
                width: '100%',
                fontSize: fontSizePx,
              }}
            >
              {line.map((word) => {
                const wordIndex = cursor;
                cursor += 1;
                return (
                  <span key={`${activePage.index}-word-${word.index}`} style={wordStyle(word, wordIndex)}>
                    {word.display}
                  </span>
                );
              })}
            </div>
          ))}

          {showProgress ? (
            <div
              style={{
                position: 'absolute',
                left: Math.round(fontSizePx * 0.5),
                right: Math.round(fontSizePx * 0.5),
                bottom: Math.round(fontSizePx * 0.14),
                height: Math.max(3, Math.round(5 * scale)),
                borderRadius: 999,
                background: 'rgba(255,255,255,0.16)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${(progress * 100).toFixed(2)}%`,
                  height: '100%',
                  borderRadius: 999,
                  background: `linear-gradient(90deg, ${accent}, ${secondaryColor})`,
                }}
              />
            </div>
          ) : (
            <div
              style={{
                position: 'absolute',
                left: '50%',
                bottom: Math.round(fontSizePx * 0.03),
                height: Math.max(3, Math.round(4 * scale)),
                width: `${Math.max(8, (pageProgress * 0.42 + 0.18) * 100).toFixed(1)}%`,
                transform: 'translateX(-50%)',
                borderRadius: 999,
                background: `linear-gradient(90deg, rgba(0,0,0,0), ${withAlpha(accent, 0.85, accent)}, rgba(0,0,0,0))`,
                opacity: clamp(1 - pageProgress * 0.35, 0.3, 1),
              }}
            />
          )}
        </div>
      </div>
    </AbsoluteFill>
  );
};

export default KineticCaptions;
