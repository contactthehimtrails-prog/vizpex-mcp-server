import React, { useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { ParallaxLayer, SpringCameraRig, useCameraState } from '../components/SpringCameraRig';
import { clamp, FONT_STACK, INK, MONO_STACK, mixHex, paletteOrDefault, readableInk, safeInsets, stageScale, withAlpha } from '../lib/theme';
import type { SpringCameraShowcaseProps } from '../lib/types';

const BEATS = ['HOLD', 'PUSH IN', 'WHIP PAN', 'SETTLE'];

const BeatHud: React.FC<{ scale: number; accent: string; secondary: string; fps: number; duration: number }> = ({
  scale,
  accent,
  secondary,
  fps,
  duration,
}) => {
  const frame = useCurrentFrame();
  const state = useCameraState();
  const beat = BEATS[Math.min(BEATS.length - 1, state.segment)] ?? BEATS[0];
  const progress = clamp(frame / Math.max(1, duration - 1), 0, 1);
  const scaleValue = state.scale;
  return (
    <>
      <div
        style={{
          position: 'absolute',
          right: Math.round(36 * scale),
          top: Math.round(32 * scale),
          display: 'flex',
          alignItems: 'center',
          gap: Math.round(12 * scale),
          padding: `${Math.round(10 * scale)}px ${Math.round(20 * scale)}px`,
          borderRadius: 999,
          background: 'rgba(6, 8, 14, 0.7)',
          border: `1px solid ${withAlpha(accent, 0.5, accent)}`,
          color: '#F7F5EF',
          fontFamily: MONO_STACK,
          fontSize: Math.round(19 * scale),
          fontWeight: 700,
          letterSpacing: '0.16em',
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
        {beat}
        <span style={{ opacity: 0.55 }}>{scaleValue.toFixed(2)}×</span>
      </div>

      <div
        style={{
          position: 'absolute',
          left: Math.round(36 * scale),
          right: Math.round(36 * scale),
          bottom: Math.round(28 * scale),
          display: 'flex',
          alignItems: 'center',
          gap: Math.round(18 * scale),
          fontFamily: MONO_STACK,
          fontSize: Math.round(17 * scale),
          letterSpacing: '0.14em',
          color: 'rgba(247,245,239,0.72)',
        }}
      >
        <span>{`${(frame / Math.max(1, fps)).toFixed(2)}s`}</span>
        <div
          style={{
            position: 'relative',
            flex: 1,
            height: Math.max(4, Math.round(6 * scale)),
            borderRadius: 999,
            background: 'rgba(255,255,255,0.14)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${(progress * 100).toFixed(2)}%`,
              height: '100%',
              borderRadius: 999,
              background: `linear-gradient(90deg, ${accent}, ${secondary})`,
            }}
          />
        </div>
        <span>{`${Math.round(progress * 100)
          .toString()
          .padStart(2, '0')}%`}</span>
      </div>
    </>
  );
};

/**
 * SpringCameraShowcase — a three-card demo that exercises SpringCameraRig:
 * hold → push in on card 01 → whip pan to card 03 → settle back to centre,
 * with parallax background plates, floating foreground chips and a beat HUD.
 */
export const SpringCameraShowcase: React.FC<SpringCameraShowcaseProps> = ({
  palette: paletteProp,
  title = 'SPRING CAMERA RIG',
  debug = false,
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
  const mint = palette[3] ?? '#22D3A6';
  const ink = palette[4] ?? '#0B0C10';
  const scale = stageScale(width, height);
  const insets = safeInsets(width, height);
  const t = frame / Math.max(1, fps);

  const cards = useMemo(
    () => [
      { id: '01', label: 'PUSH IN', detail: 'spring(damping 17, stiffness 190)', colour: accent, cx: width * 0.24 },
      { id: '02', label: 'PARALLAX', detail: 'four depth planes, zero keyframe drift', colour: cool, cx: width * 0.5 },
      { id: '03', label: 'WHIP PAN', detail: 'blur peaks mid-travel, settles clean', colour: secondary, cx: width * 0.76 },
    ],
    [width, accent, cool, secondary],
  );

  const keyframes = useMemo(
    () => [
      { frame: 0, x: 0, y: 0, scale: 1.0, rotation: 0, blur: 0 },
      { frame: Math.round(duration * 0.26), x: -width * 0.245, y: -height * 0.02, scale: 1.38, rotation: -1.4, blur: 0.35 },
      { frame: Math.round(duration * 0.56), x: width * 0.255, y: height * 0.02, scale: 1.42, rotation: 1.3, blur: 0.85 },
      { frame: Math.round(duration * 0.8), x: 0, y: 0, scale: 1.05, rotation: 0, blur: 0.1 },
      { frame: Math.max(1, duration - 1), x: 0, y: 0, scale: 1.0, rotation: 0, blur: 0 },
    ],
    [duration, width, height],
  );

  const cardW = width * 0.205;
  const cardH = Math.min(height * 0.52, cardW * 1.34);
  const cardY = height * 0.5 - cardH / 2 + height * 0.04;
  const chipFloat = Math.sin(t * 2 * Math.PI * 0.4) * 12;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_STACK, backgroundColor: '#05060B' }}>
      <SpringCameraRig
        keyframes={keyframes}
        damping={17}
        stiffness={190}
        mass={0.7}
        impactShake={0.35}
        vignette={0.45}
        backgroundColor="#05060B"
        debug={debug}
        overlay={<BeatHud scale={scale} accent={accent} secondary={secondary} fps={fps} duration={duration} />}
      >
        {/* Depth 0.12 — deep gradient plate */}
        <ParallaxLayer depth={0.12} zoomResponse={0.2}>
          <AbsoluteFill
            style={{
              inset: '-14%',
              background: `radial-gradient(circle at 22% 30%, ${mixHex(ink, accent, 0.45)} 0%, rgba(0,0,0,0) 46%), radial-gradient(circle at 78% 68%, ${mixHex(ink, cool, 0.5)} 0%, rgba(0,0,0,0) 50%), linear-gradient(160deg, #0B0D18 0%, #05060B 100%)`,
            }}
          />
        </ParallaxLayer>

        {/* Depth 0.3 — dot grid + oversized outlined word */}
        <ParallaxLayer depth={0.3} zoomResponse={0.2}>
          <AbsoluteFill
            style={{
              inset: '-14%',
              backgroundImage: 'radial-gradient(rgba(255,255,255,0.1) 1.5px, rgba(0,0,0,0) 1.7px)',
              backgroundSize: `${Math.round(48 * scale)}px ${Math.round(48 * scale)}px`,
              opacity: 0.55,
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: '-6%',
              top: '6%',
              fontSize: Math.round(width * 0.2),
              fontWeight: 980,
              letterSpacing: '-0.04em',
              lineHeight: 0.85,
              color: 'transparent',
              WebkitTextStroke: `2px ${withAlpha('#FFFFFF', 0.12)}`,
              whiteSpace: 'nowrap',
            }}
          >
            MOTION
          </div>
        </ParallaxLayer>

        {/* Depth 0.6 — soft glow behind the cards */}
        <ParallaxLayer depth={0.6} zoomResponse={0.3}>
          <div
            style={{
              position: 'absolute',
              width: width * 0.72,
              height: height * 0.6,
              left: width * 0.14,
              top: height * 0.18,
              borderRadius: '50%',
              background: `radial-gradient(ellipse at center, ${withAlpha(accent, 0.22, accent)} 0%, rgba(0,0,0,0) 68%)`,
              filter: 'blur(20px)',
            }}
          />
        </ParallaxLayer>

        {/* Depth 1 — the three cards the camera visits */}
        <ParallaxLayer depth={1}>
          {cards.map((card, index) => {
            const rotate = index === 0 ? -4 : index === 2 ? 4 : 0;
            const lift = index === 1 ? -height * 0.025 : 0;
            return (
              <div
                key={card.id}
                style={{
                  position: 'absolute',
                  left: card.cx - cardW / 2,
                  top: cardY + lift,
                  width: cardW,
                  height: cardH,
                  borderRadius: Math.round(34 * scale),
                  background: 'rgba(11, 13, 22, 0.82)',
                  border: `1px solid ${withAlpha('#FFFFFF', 0.16)}`,
                  boxShadow: `0 ${Math.round(40 * scale)}px ${Math.round(70 * scale)}px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.08)`,
                  transform: `rotate(${rotate}deg)`,
                  padding: Math.round(26 * scale),
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    flex: 1,
                    borderRadius: Math.round(22 * scale),
                    background: `linear-gradient(150deg, ${card.colour} 0%, ${mixHex(card.colour, '#05060B', 0.62)} 70%, #0A0C14 100%)`,
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      inset: '-30%',
                      background: `repeating-linear-gradient(120deg, ${withAlpha('#FFFFFF', 0.12)} 0px, ${withAlpha('#FFFFFF', 0.12)} 2px, rgba(0,0,0,0) 2px, rgba(0,0,0,0) 22px)`,
                      transform: `translateX(${Math.sin(t * 0.9 + index) * 14}px)`,
                    }}
                  />
                  <div
                    style={{
                      position: 'relative',
                      fontFamily: MONO_STACK,
                      fontSize: Math.round(cardW * 0.3),
                      fontWeight: 800,
                      letterSpacing: '-0.04em',
                      color: readableInk(card.colour, accent),
                      textShadow: '0 4px 22px rgba(0,0,0,0.28)',
                    }}
                  >
                    {card.id}
                  </div>
                  <div
                    style={{
                      position: 'absolute',
                      left: Math.round(16 * scale),
                      top: Math.round(16 * scale),
                      padding: `${Math.round(6 * scale)}px ${Math.round(12 * scale)}px`,
                      borderRadius: 999,
                      background: 'rgba(5,6,11,0.5)',
                      color: '#F7F5EF',
                      fontFamily: MONO_STACK,
                      fontSize: Math.round(14 * scale),
                      letterSpacing: '0.14em',
                    }}
                  >
                    DEPTH 1.00
                  </div>
                </div>
                <div style={{ marginTop: Math.round(22 * scale) }}>
                  <div
                    style={{
                      fontSize: Math.round(34 * scale),
                      fontWeight: 950,
                      letterSpacing: '-0.02em',
                      textTransform: 'uppercase',
                      color: '#F7F5EF',
                    }}
                  >
                    {card.label}
                  </div>
                  <div
                    style={{
                      marginTop: Math.round(8 * scale),
                      fontFamily: MONO_STACK,
                      fontSize: Math.round(15 * scale),
                      lineHeight: 1.45,
                      color: 'rgba(247,245,239,0.62)',
                    }}
                  >
                    {card.detail}
                  </div>
                </div>
              </div>
            );
          })}
        </ParallaxLayer>

        {/* Depth 1.28 — foreground chips and title lockup */}
        <ParallaxLayer depth={1.28} zoomResponse={0.4}>
          <div
            style={{
              position: 'absolute',
              left: Math.max(insets.left, Math.round(44 * scale)),
              top: Math.max(insets.top, Math.round(40 * scale)) - Math.round(8 * scale),
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: Math.round(10 * scale),
                padding: `${Math.round(8 * scale)}px ${Math.round(18 * scale)}px`,
                borderRadius: 999,
                background: withAlpha(secondary, 0.16, secondary),
                border: `1px solid ${withAlpha(secondary, 0.55, secondary)}`,
                color: secondary,
                fontFamily: MONO_STACK,
                fontSize: Math.round(18 * scale),
                fontWeight: 700,
                letterSpacing: '0.18em',
              }}
            >
              <span style={{ width: Math.round(8 * scale), height: Math.round(8 * scale), borderRadius: 2, background: accent }} />
              2.5D · SPRING PHYSICS
            </div>
            <div
              style={{
                marginTop: Math.round(16 * scale),
                maxWidth: width * 0.56,
                fontSize: Math.round(84 * scale),
                fontWeight: 980,
                lineHeight: 0.92,
                letterSpacing: '-0.04em',
                textTransform: 'uppercase',
                color: '#F7F5EF',
                textShadow: '0 8px 36px rgba(0,0,0,0.6)',
              }}
            >
              {title}
            </div>
          </div>

          <div
            style={{
              position: 'absolute',
              right: Math.max(insets.right, Math.round(44 * scale)),
              bottom: Math.round(height * 0.12) + chipFloat * 0.5,
              display: 'flex',
              alignItems: 'center',
              gap: Math.round(12 * scale),
              padding: `${Math.round(12 * scale)}px ${Math.round(22 * scale)}px`,
              borderRadius: Math.round(18 * scale),
              background: 'rgba(8, 10, 18, 0.72)',
              border: `1px solid ${withAlpha(mint, 0.45, mint)}`,
              color: '#F7F5EF',
              fontFamily: MONO_STACK,
              fontSize: Math.round(17 * scale),
              letterSpacing: '0.1em',
              transform: `rotate(${(Math.sin(t * 1.4) * 1.6).toFixed(2)}deg)`,
              boxShadow: `0 ${Math.round(18 * scale)}px ${Math.round(36 * scale)}px rgba(0,0,0,0.45)`,
            }}
          >
            <span style={{ width: Math.round(10 * scale), height: Math.round(10 * scale), borderRadius: '50%', background: mint }} />
            4 DEPTH PLANES · 1 SPRING / SEGMENT
          </div>
        </ParallaxLayer>
      </SpringCameraRig>
    </AbsoluteFill>
  );
};

export default SpringCameraShowcase;
