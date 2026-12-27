/**
 * Deterministic tool-generation matrices.
 *
 * Every row in these tables produces real registry tools backed by the same
 * patch handlers used by the hand-written core tools. Keeping the tables as
 * plain data guarantees names are unique, ranges are documented in JSON Schema
 * and the registry size can be asserted in tests.
 */

export interface NumericPropertySpec {
  key: string;
  label: string;
  group: 'transform' | 'crop' | 'color' | 'composite' | 'audio' | 'timing' | 'typography' | '3d';
  unit: string;
  min: number;
  max: number;
  default: number;
  step: number;
  description: string;
  /** Whether a per-property keyframe tool family is generated for this property. */
  keyframe?: boolean;
}

export const NUMERIC_CLIP_PROPERTIES: NumericPropertySpec[] = [
  // ── Transform ────────────────────────────────────────────────────────────
  { key: 'position_x', label: 'X position', group: 'transform', unit: 'normalized', min: -2, max: 3, default: 0.5, step: 0.01, description: 'Horizontal anchor position as a fraction of frame width (0 = left edge, 0.5 = center, 1 = right edge).', keyframe: true },
  { key: 'position_y', label: 'Y position', group: 'transform', unit: 'normalized', min: -2, max: 3, default: 0.5, step: 0.01, description: 'Vertical anchor position as a fraction of frame height (0 = top edge, 0.5 = center, 1 = bottom edge).', keyframe: true },
  { key: 'scale', label: 'Scale', group: 'transform', unit: 'multiplier', min: 0.01, max: 10, default: 1, step: 0.01, description: 'Uniform clip scale where 1 = 100% of the frame-fitted size.', keyframe: true },
  { key: 'scale_x', label: 'Horizontal scale', group: 'transform', unit: 'multiplier', min: 0.01, max: 10, default: 1, step: 0.01, description: 'Horizontal-only scale multiplier (stretch).', keyframe: true },
  { key: 'scale_y', label: 'Vertical scale', group: 'transform', unit: 'multiplier', min: 0.01, max: 10, default: 1, step: 0.01, description: 'Vertical-only scale multiplier (squash).', keyframe: true },
  { key: 'rotation_deg', label: 'Rotation', group: 'transform', unit: 'degrees', min: -3600, max: 3600, default: 0, step: 0.5, description: 'Clockwise rotation in degrees around the anchor point.', keyframe: true },
  { key: 'anchor_x', label: 'Anchor X', group: 'transform', unit: 'normalized', min: 0, max: 1, default: 0.5, step: 0.01, description: 'Transform origin along the clip width (0 = left, 1 = right).', keyframe: true },
  { key: 'anchor_y', label: 'Anchor Y', group: 'transform', unit: 'normalized', min: 0, max: 1, default: 0.5, step: 0.01, description: 'Transform origin along the clip height (0 = top, 1 = bottom).', keyframe: true },
  { key: 'skew_x_deg', label: 'Horizontal skew', group: 'transform', unit: 'degrees', min: -85, max: 85, default: 0, step: 0.5, description: 'Horizontal shear angle in degrees.' },
  { key: 'skew_y_deg', label: 'Vertical skew', group: 'transform', unit: 'degrees', min: -85, max: 85, default: 0, step: 0.5, description: 'Vertical shear angle in degrees.' },
  // ── 3D ───────────────────────────────────────────────────────────────────
  { key: 'rotate_x_deg', label: '3D rotate X', group: '3d', unit: 'degrees', min: -180, max: 180, default: 0, step: 0.5, description: 'Pitch rotation around the horizontal axis for card-flip effects.' },
  { key: 'rotate_y_deg', label: '3D rotate Y', group: '3d', unit: 'degrees', min: -180, max: 180, default: 0, step: 0.5, description: 'Yaw rotation around the vertical axis for card-flip effects.' },
  { key: 'perspective_px', label: 'Perspective', group: '3d', unit: 'pixels', min: 0, max: 5000, default: 800, step: 10, description: 'Perspective distance in pixels used by 3D rotations (0 = flat).' },
  { key: 'z_position_px', label: 'Z position', group: '3d', unit: 'pixels', min: -5000, max: 5000, default: 0, step: 10, description: 'Depth offset in pixels (negative moves away from the viewer).' },
  // ── Crop & shape ─────────────────────────────────────────────────────────
  { key: 'crop_top', label: 'Crop top', group: 'crop', unit: 'normalized', min: 0, max: 0.95, default: 0, step: 0.005, description: 'Fraction of the source height cropped from the top edge.' },
  { key: 'crop_bottom', label: 'Crop bottom', group: 'crop', unit: 'normalized', min: 0, max: 0.95, default: 0, step: 0.005, description: 'Fraction of the source height cropped from the bottom edge.' },
  { key: 'crop_left', label: 'Crop left', group: 'crop', unit: 'normalized', min: 0, max: 0.95, default: 0, step: 0.005, description: 'Fraction of the source width cropped from the left edge.' },
  { key: 'crop_right', label: 'Crop right', group: 'crop', unit: 'normalized', min: 0, max: 0.95, default: 0, step: 0.005, description: 'Fraction of the source width cropped from the right edge.' },
  { key: 'corner_radius_px', label: 'Corner radius', group: 'crop', unit: 'pixels', min: 0, max: 2000, default: 0, step: 1, description: 'Corner rounding radius in pixels for rounded-rectangle masks and callouts.', keyframe: true },
  // ── Opacity & color ──────────────────────────────────────────────────────
  { key: 'opacity', label: 'Opacity', group: 'composite', unit: 'normalized', min: 0, max: 1, default: 1, step: 0.01, description: 'Layer opacity where 0 = invisible and 1 = fully opaque.', keyframe: true },
  { key: 'brightness', label: 'Brightness', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Brightness offset in the -1..1 range used by FFmpeg eq/colorbalance filters.', keyframe: true },
  { key: 'contrast', label: 'Contrast', group: 'color', unit: 'multiplier', min: 0, max: 3, default: 1, step: 0.01, description: 'Contrast multiplier (1 = neutral).', keyframe: true },
  { key: 'saturation', label: 'Saturation', group: 'color', unit: 'multiplier', min: 0, max: 3, default: 1, step: 0.01, description: 'Saturation multiplier (0 = grayscale, 1 = neutral).', keyframe: true },
  { key: 'exposure', label: 'Exposure', group: 'color', unit: 'stops', min: -5, max: 5, default: 0, step: 0.05, description: 'Exposure compensation in stops.', keyframe: true },
  { key: 'temperature', label: 'Temperature', group: 'color', unit: 'percent', min: -100, max: 100, default: 0, step: 1, description: 'White-balance temperature shift (-100 cool/blue, +100 warm/orange).', keyframe: true },
  { key: 'tint', label: 'Tint', group: 'color', unit: 'percent', min: -100, max: 100, default: 0, step: 1, description: 'White-balance tint shift (-100 green, +100 magenta).', keyframe: true },
  { key: 'vibrance', label: 'Vibrance', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Selective saturation boost that protects already-saturated colors.' },
  { key: 'highlights', label: 'Highlights', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Highlight recovery (-1 pulls highlights down, +1 lifts them).' },
  { key: 'shadows', label: 'Shadows', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Shadow lift (-1 crushes, +1 lifts shadows).' },
  { key: 'whites', label: 'Whites', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'White point level adjustment.' },
  { key: 'blacks', label: 'Blacks', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Black point level adjustment.' },
  { key: 'gamma', label: 'Gamma', group: 'color', unit: 'multiplier', min: 0.1, max: 3, default: 1, step: 0.01, description: 'Midtone gamma (1 = neutral).' },
  { key: 'hue', label: 'Hue', group: 'color', unit: 'degrees', min: -180, max: 180, default: 0, step: 1, description: 'Hue rotation in degrees.', keyframe: true },
  { key: 'lift', label: 'Lift', group: 'color', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.01, description: 'Lift control for shadow tinting and washed-film looks.' },
  { key: 'sharpen', label: 'Sharpen', group: 'color', unit: 'multiplier', min: 0, max: 2, default: 0, step: 0.05, description: 'Unsharp-mask amount (0 = off, 1 = strong).', keyframe: true },
  { key: 'blur_px', label: 'Gaussian blur', group: 'color', unit: 'pixels', min: 0, max: 100, default: 0, step: 0.5, description: 'Gaussian blur sigma in pixels (also used for background blur).', keyframe: true },
  { key: 'vignette', label: 'Vignette', group: 'color', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Darkened edge vignette strength.', keyframe: true },
  { key: 'grain', label: 'Film grain', group: 'color', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Additive film-grain strength.' },
  { key: 'fade', label: 'Fade to black', group: 'color', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Fade level where 0 = no fade and 1 = fully black (keyframe for fades).' },
  { key: 'glow_strength', label: 'Glow strength', group: 'color', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Bloom/glow halo strength for highlights and neon text.', keyframe: true },
  { key: 'chromatic_aberration', label: 'Chromatic aberration', group: 'color', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'RGB channel split strength for retro lens looks or glitch hits.', keyframe: true },
  // ── Composite & text boxes ───────────────────────────────────────────────
  { key: 'pixelate_size', label: 'Pixelate size', group: 'composite', unit: 'pixels', min: 1, max: 200, default: 1, step: 1, description: 'Mosaic block size (1 = off); animate for pixelate transitions or face blur.' },
  { key: 'stroke_width_px', label: 'Stroke width', group: 'typography', unit: 'pixels', min: 0, max: 200, default: 0, step: 1, description: 'Outline or caption stroke width in pixels.', keyframe: true },
  { key: 'shadow_opacity', label: 'Shadow opacity', group: 'composite', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Drop-shadow opacity for titles, graphics and captions.' },
  { key: 'shadow_blur_px', label: 'Shadow blur', group: 'composite', unit: 'pixels', min: 0, max: 200, default: 0, step: 1, description: 'Drop-shadow blur radius in pixels.' },
  { key: 'background_opacity', label: 'Background opacity', group: 'composite', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Opacity of the caption or title background box.' },
  // ── Audio ────────────────────────────────────────────────────────────────
  { key: 'volume_db', label: 'Volume', group: 'audio', unit: 'decibels', min: -60, max: 24, default: 0, step: 0.5, description: 'Clip gain in dB applied before track processing.', keyframe: true },
  { key: 'pan', label: 'Pan', group: 'audio', unit: 'normalized', min: -1, max: 1, default: 0, step: 0.05, description: 'Stereo pan (-1 hard left, 0 center, +1 hard right).', keyframe: true },
  { key: 'pitch_semitones', label: 'Pitch shift', group: 'audio', unit: 'semitones', min: -24, max: 24, default: 0, step: 1, description: 'Pitch shift in semitones independent of clip speed.', keyframe: true },
  { key: 'fade_in_sec', label: 'Audio fade in', group: 'audio', unit: 'seconds', min: 0, max: 60, default: 0, step: 0.05, description: 'Audio fade-in duration from the clip start.' },
  { key: 'fade_out_sec', label: 'Audio fade out', group: 'audio', unit: 'seconds', min: 0, max: 60, default: 0, step: 0.05, description: 'Audio fade-out duration to the clip end.' },
  { key: 'lowpass_hz', label: 'Low-pass filter', group: 'audio', unit: 'hertz', min: 0, max: 24000, default: 0, step: 50, description: 'Low-pass cutoff in Hz (0 = off); muffle or create underwater effects.' },
  { key: 'highpass_hz', label: 'High-pass filter', group: 'audio', unit: 'hertz', min: 0, max: 24000, default: 0, step: 10, description: 'High-pass cutoff in Hz (0 = off); remove rumble or thin music under a voice.' },
  { key: 'dehum_hz', label: 'De-hum notch', group: 'audio', unit: 'hertz', min: 0, max: 120, default: 0, step: 10, description: 'Hum notch frequency in Hz (50 or 60; 0 = off).' },
  { key: 'compression_threshold_db', label: 'Compression threshold', group: 'audio', unit: 'decibels', min: -60, max: 0, default: -18, step: 1, description: 'Compressor threshold in dB for clip-level dynamics control.' },
  { key: 'compression_ratio', label: 'Compression ratio', group: 'audio', unit: 'ratio', min: 1, max: 20, default: 2, step: 0.5, description: 'Compressor ratio (1 = off).' },
  { key: 'reverb_mix', label: 'Reverb mix', group: 'audio', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Reverb wet/dry mix.' },
  { key: 'delay_ms', label: 'Delay', group: 'audio', unit: 'milliseconds', min: 0, max: 2000, default: 0, step: 10, description: 'Echo/delay time in milliseconds (0 = off).' },
  { key: 'stereo_width', label: 'Stereo width', group: 'audio', unit: 'multiplier', min: 0, max: 3, default: 1, step: 0.05, description: 'Mid/side stereo width (0 = mono, 1 = unchanged, >1 wider).' },
  { key: 'ducking_db', label: 'Ducking depth', group: 'audio', unit: 'decibels', min: -40, max: 0, default: 0, step: 0.5, description: 'Side-chain ducking amount applied to this clip when a voice track is active.' },
  // ── Timing & motion ──────────────────────────────────────────────────────
  { key: 'motion_blur_shutter', label: 'Motion blur shutter', group: 'timing', unit: 'fraction', min: 0, max: 2, default: 0.5, step: 0.05, description: 'Shutter angle expressed as a 180-degree fraction (0 = off, 0.5 = 180°).' },
  { key: 'time_offset_sec', label: 'Time offset', group: 'timing', unit: 'seconds', min: -60, max: 60, default: 0, step: 0.05, description: 'Additional source-time offset in seconds applied on top of source_in_sec.' },
  { key: 'frame_hold', label: 'Frame hold', group: 'timing', unit: 'frames', min: 1, max: 30, default: 1, step: 1, description: 'Strobe/frame-hold cadence in frames (1 = every frame, higher = stop-motion look).' },
  { key: 'frame_blend', label: 'Frame blend', group: 'timing', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.05, description: 'Blend between adjacent frames for slow-motion smoothing (0 = off).' },
  // ── Typography ───────────────────────────────────────────────────────────
  { key: 'font_size_px', label: 'Font size', group: 'typography', unit: 'pixels', min: 8, max: 600, default: 72, step: 1, description: 'Font size in sequence pixels for text and caption layers.', keyframe: true },
  { key: 'font_weight', label: 'Font weight', group: 'typography', unit: 'weight', min: 100, max: 900, default: 800, step: 100, description: 'Variable font weight (100 thin – 900 black).' },
  { key: 'letter_spacing_px', label: 'Letter spacing', group: 'typography', unit: 'pixels', min: -20, max: 100, default: 0, step: 0.5, description: 'Extra tracking between letters in pixels.' },
  { key: 'line_height', label: 'Line height', group: 'typography', unit: 'multiplier', min: 0.6, max: 3, default: 1.08, step: 0.01, description: 'Line height multiplier for multi-line text.' },
  { key: 'max_width_pct', label: 'Max text width', group: 'typography', unit: 'percent', min: 10, max: 100, default: 78, step: 1, description: 'Maximum text box width as a percentage of frame width.' },
  { key: 'padding_x_px', label: 'Horizontal padding', group: 'typography', unit: 'pixels', min: 0, max: 200, default: 22, step: 1, description: 'Horizontal padding inside a caption or title background box.' },
  { key: 'padding_y_px', label: 'Vertical padding', group: 'typography', unit: 'pixels', min: 0, max: 200, default: 12, step: 1, description: 'Vertical padding inside a caption or title background box.' },
  { key: 'position_y_pct', label: 'Vertical position', group: 'typography', unit: 'percent', min: 0, max: 100, default: 66, step: 1, description: 'Vertical anchor of text or captions as a percentage of frame height from the top.' },
  { key: 'highlight_scale', label: 'Active word scale', group: 'typography', unit: 'multiplier', min: 1, max: 2.5, default: 1.08, step: 0.01, description: 'Scale multiplier applied to the currently spoken word in kinetic captions.' },
  { key: 'animation_duration_frames', label: 'Animation duration', group: 'timing', unit: 'frames', min: 1, max: 90, default: 8, step: 1, description: 'Entrance animation duration in frames for titles and captions.' },
];

export const KEYFRAME_PROPERTIES = NUMERIC_CLIP_PROPERTIES.filter((prop) => prop.keyframe);

export interface EnumPropertySpec {
  key: string;
  label: string;
  default: string;
  values: readonly string[];
  description: string;
}

export const ENUM_CLIP_PROPERTIES: EnumPropertySpec[] = [
  { key: 'blend_mode', label: 'Blend mode', default: 'normal', values: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color_dodge', 'color_burn', 'soft_light', 'hard_light', 'difference', 'exclusion', 'add', 'hue', 'saturation', 'color', 'luminosity'], description: 'Compositing blend mode for how this clip mixes with the layers below.' },
  { key: 'fit_mode', label: 'Fit mode', default: 'cover', values: ['cover', 'contain', 'fill', 'stretch', 'none'], description: 'How source media is fitted into the frame before transforms are applied.' },
  { key: 'flip_mode', label: 'Flip / mirror', default: 'none', values: ['none', 'horizontal', 'vertical', 'both'], description: 'Mirror the clip horizontally, vertically or both.' },
  { key: 'mask_shape', label: 'Mask shape', default: 'none', values: ['none', 'rectangle', 'rounded_rectangle', 'ellipse'], description: 'Built-in mask shape clipped around the clip.' },
  { key: 'mask_invert', label: 'Invert mask', default: 'off', values: ['off', 'on'], description: 'Show only the area outside the mask shape when on.' },
  { key: 'speed_interpolation', label: 'Speed interpolation', default: 'linear', values: ['nearest', 'linear', 'blend', 'optical_flow'], description: 'Frame interpolation used when speed is not 100%.' },
  { key: 'audio_channel_mode', label: 'Audio channel mode', default: 'stereo', values: ['stereo', 'mono_left', 'mono_right', 'swap', 'mono_mix'], description: 'Channel routing for the clip audio.' },
  { key: 'audio_fade_shape', label: 'Audio fade shape', default: 'linear', values: ['linear', 'exponential', 'logarithmic', 's_curve'], description: 'Curve shape used for audio fade in/out.' },
  { key: 'keyframe_default_interpolation', label: 'Default keyframe interpolation', default: 'linear', values: ['linear', 'hold', 'bezier', 'spring'], description: 'Interpolation applied to new keyframes when the tool does not specify one.' },
  { key: 'input_color_space', label: 'Input color space', default: 'auto', values: ['auto', 'rec709', 'rec2020', 'srgb', 'log', 'hlg', 'pq'], description: 'Color space assumed for the clip source media before transforms.' },
  { key: 'direction', label: 'Direction', default: 'forward', values: ['forward', 'reverse', 'ping_pong'], description: 'Playback direction of the clip media.' },
  { key: 'loop_mode', label: 'Loop mode', default: 'none', values: ['none', 'loop', 'hold_last'], description: 'Behavior when the clip timeline is longer than its source range.' },
  { key: 'vertical_anchor', label: 'Vertical anchor preset', default: 'middle', values: ['top', 'middle', 'bottom'], description: 'Convenience anchor preset for positioning text and graphics vertically.' },
  { key: 'horizontal_anchor', label: 'Horizontal anchor preset', default: 'center', values: ['left', 'center', 'right'], description: 'Convenience anchor preset for positioning text and graphics horizontally.' },
  { key: 'text_align', label: 'Text alignment', default: 'center', values: ['left', 'center', 'right', 'justify'], description: 'Paragraph alignment for title and caption text.' },
  { key: 'caption_animation', label: 'Caption animation style', default: 'word_pop', values: ['word_pop', 'page_slide', 'typewriter', 'karaoke_fill', 'none'], description: 'Kinetic animation used when this clip is a caption layer.' },
  { key: 'motion_blur_mode', label: 'Motion blur mode', default: 'off', values: ['off', 'frame_blend', 'optical_flow'], description: 'Algorithm used to synthesize motion blur.' },
  { key: 'denoise_mode', label: 'Denoise mode', default: 'off', values: ['off', 'light', 'medium', 'strong'], description: 'Temporal/spatial noise reduction preset for the clip.' },
  { key: 'stabilization_mode', label: 'Stabilization mode', default: 'off', values: ['off', 'basic', 'cinematic'], description: 'Warp stabilizer preset for shaky source footage.' },
  { key: 'rolling_shutter_correction', label: 'Rolling shutter correction', default: 'off', values: ['off', 'auto', 'on'], description: 'Correct skew from rolling-shutter sensors (for whip pans and fast moves).' },
  { key: 'color_range', label: 'Color range', default: 'auto', values: ['auto', 'limited', 'full'], description: 'Input/output luminance range interpretation.' },
  { key: 'proxy_quality', label: 'Proxy quality', default: 'standard', values: ['draft', 'standard', 'high'], description: 'Target quality when generating or switching to a linked proxy.' },
];

export const XFADE_TRANSITIONS: readonly string[] = [
  'fade',
  'fadeblack',
  'fadewhite',
  'fadegrays',
  'fadefast',
  'fadeslow',
  'wipeleft',
  'wiperight',
  'wipeup',
  'wipedown',
  'wipetl',
  'wipetr',
  'wipebl',
  'wipebr',
  'slideleft',
  'slideright',
  'slideup',
  'slidedown',
  'smoothleft',
  'smoothright',
  'smoothup',
  'smoothdown',
  'circlecrop',
  'rectcrop',
  'circleopen',
  'circleclose',
  'vertopen',
  'vertclose',
  'horzopen',
  'horzclose',
  'dissolve',
  'pixelize',
  'radial',
  'distance',
  'diagtl',
  'diagtr',
  'diagbl',
  'diagbr',
  'hlslice',
  'hrslice',
  'vuslice',
  'vdslice',
  'hblur',
  'squeezeh',
  'squeezev',
  'zoomin',
  'hlwind',
  'hrwind',
  'vuwind',
  'vdwind',
  'coverleft',
  'coverright',
  'coverup',
  'coverdown',
  'revealleft',
  'revealright',
];

export interface TrackStripPropertySpec {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  default: number;
  step: number;
  description: string;
}

export const AUDIO_TRACK_PROPERTIES: TrackStripPropertySpec[] = [
  { key: 'highpass_hz', label: 'High-pass', unit: 'hertz', min: 0, max: 2000, default: 0, step: 5, description: 'High-pass filter cutoff in Hz to remove rumble and plosives (0 = off; voice preset uses 80 Hz).' },
  { key: 'lowpass_hz', label: 'Low-pass', unit: 'hertz', min: 0, max: 24000, default: 0, step: 100, description: 'Low-pass filter cutoff in Hz (0 = off).' },
  { key: 'peq_freq_hz', label: 'EQ frequency', unit: 'hertz', min: 20, max: 20000, default: 1000, step: 10, description: 'Center frequency of the single parametric EQ band in Hz.' },
  { key: 'peq_gain_db', label: 'EQ gain', unit: 'decibels', min: -24, max: 24, default: 0, step: 0.5, description: 'Gain of the parametric EQ band in dB.' },
  { key: 'peq_q', label: 'EQ Q', unit: 'ratio', min: 0.1, max: 20, default: 1, step: 0.05, description: 'Quality factor (width) of the parametric EQ band.' },
  { key: 'deesser', label: 'De-esser', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.05, description: 'De-esser strength (0 = off, 1 = maximum sibilance reduction).' },
  { key: 'denoise_db', label: 'Denoise', unit: 'decibels', min: 0, max: 24, default: 0, step: 1, description: 'Broadband noise-reduction depth in dB (0 = off).' },
  { key: 'compressor_threshold_db', label: 'Compressor threshold', unit: 'decibels', min: -60, max: 0, default: -18, step: 1, description: 'Compressor threshold in dB.' },
  { key: 'compressor_ratio', label: 'Compressor ratio', unit: 'ratio', min: 1, max: 20, default: 2, step: 0.5, description: 'Compressor ratio (1 = no compression).' },
  { key: 'compressor_attack_ms', label: 'Compressor attack', unit: 'milliseconds', min: 0.1, max: 200, default: 10, step: 1, description: 'Compressor attack time in milliseconds.' },
  { key: 'compressor_release_ms', label: 'Compressor release', unit: 'milliseconds', min: 10, max: 2000, default: 120, step: 10, description: 'Compressor release time in milliseconds.' },
  { key: 'limiter_ceiling_db', label: 'Limiter ceiling', unit: 'decibels', min: -12, max: 0, default: -1, step: 0.1, description: 'True-peak limiter ceiling in dBFS.' },
  { key: 'duck_amount_db', label: 'Ducking amount', unit: 'decibels', min: -40, max: 0, default: -6, step: 0.5, description: 'Gain reduction in dB applied under dialogue when ducking is enabled.' },
  { key: 'duck_attack_ms', label: 'Ducking attack', unit: 'milliseconds', min: 1, max: 500, default: 20, step: 1, description: 'Ducking attack time in milliseconds.' },
  { key: 'duck_release_ms', label: 'Ducking release', unit: 'milliseconds', min: 10, max: 3000, default: 220, step: 10, description: 'Ducking release time in milliseconds.' },
  { key: 'stereo_width', label: 'Stereo width', unit: 'multiplier', min: 0, max: 3, default: 1, step: 0.05, description: 'Mid/side stereo width (0 = mono, 1 = unchanged).' },
  { key: 'reverb_mix', label: 'Reverb mix', unit: 'normalized', min: 0, max: 0.6, default: 0, step: 0.01, description: 'Reverb wet mix (0 = off, 0.6 = maximum).' },
  { key: 'delay_ms', label: 'Delay', unit: 'milliseconds', min: 0, max: 1000, default: 0, step: 10, description: 'Echo delay time in milliseconds (0 = off).' },
  { key: 'exciter', label: 'Exciter', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.05, description: 'High-frequency harmonic exciter amount.' },
  { key: 'loudness_target_lufs', label: 'Loudness target', unit: 'LUFS', min: -32, max: -8, default: -14, step: 0.5, description: 'Integrated loudness target for this track in LUFS.' },
];

export const CAPTION_STYLE_NUMERIC_PROPERTIES: TrackStripPropertySpec[] = [
  { key: 'font_size_px', label: 'Font size', unit: 'pixels', min: 16, max: 300, default: 72, step: 1, description: 'Caption font size in pixels at the sequence resolution.' },
  { key: 'font_weight', label: 'Font weight', unit: 'weight', min: 100, max: 900, default: 800, step: 100, description: 'Variable font weight (400 regular, 800 heavy).' },
  { key: 'stroke_width_px', label: 'Stroke width', unit: 'pixels', min: 0, max: 40, default: 8, step: 0.5, description: 'Outline width around caption glyphs in pixels.' },
  { key: 'shadow_opacity', label: 'Shadow opacity', unit: 'normalized', min: 0, max: 1, default: 0.45, step: 0.01, description: 'Caption drop-shadow opacity.' },
  { key: 'shadow_offset_x_px', label: 'Shadow X offset', unit: 'pixels', min: -50, max: 50, default: 0, step: 1, description: 'Horizontal drop-shadow offset in pixels.' },
  { key: 'shadow_offset_y_px', label: 'Shadow Y offset', unit: 'pixels', min: -50, max: 50, default: 4, step: 1, description: 'Vertical drop-shadow offset in pixels.' },
  { key: 'shadow_blur_px', label: 'Shadow blur', unit: 'pixels', min: 0, max: 80, default: 12, step: 1, description: 'Drop-shadow blur radius in pixels.' },
  { key: 'background_opacity', label: 'Background opacity', unit: 'normalized', min: 0, max: 1, default: 0, step: 0.01, description: 'Opacity of the caption backdrop box (0 = no box, 0.7+ = broadcast box).' },
  { key: 'position_y_pct', label: 'Vertical position', unit: 'percent', min: 5, max: 95, default: 66, step: 1, description: 'Vertical caption anchor as a percentage of frame height from the top.' },
  { key: 'max_width_pct', label: 'Max width', unit: 'percent', min: 20, max: 100, default: 78, step: 1, description: 'Maximum caption block width as a percentage of frame width.' },
  { key: 'line_height', label: 'Line height', unit: 'multiplier', min: 0.8, max: 2.5, default: 1.08, step: 0.01, description: 'Line height multiplier between caption lines.' },
  { key: 'letter_spacing_px', label: 'Letter spacing', unit: 'pixels', min: -10, max: 40, default: 0, step: 0.5, description: 'Tracking between letters in pixels.' },
  { key: 'word_spacing_px', label: 'Word spacing', unit: 'pixels', min: 0, max: 60, default: 0, step: 1, description: 'Extra spacing between words in pixels.' },
  { key: 'words_per_page', label: 'Words per page', unit: 'count', min: 1, max: 8, default: 3, step: 1, description: 'Number of words shown together in one kinetic caption page.' },
  { key: 'corner_radius_px', label: 'Corner radius', unit: 'pixels', min: 0, max: 80, default: 18, step: 1, description: 'Corner radius of the caption backdrop box in pixels.' },
  { key: 'padding_x_px', label: 'Horizontal padding', unit: 'pixels', min: 0, max: 100, default: 22, step: 1, description: 'Horizontal padding inside the caption backdrop box.' },
  { key: 'padding_y_px', label: 'Vertical padding', unit: 'pixels', min: 0, max: 100, default: 12, step: 1, description: 'Vertical padding inside the caption backdrop box.' },
  { key: 'animation_duration_frames', label: 'Animation duration', unit: 'frames', min: 1, max: 60, default: 8, step: 1, description: 'Word/page entrance animation length in frames.' },
  { key: 'spring_damping', label: 'Spring damping', unit: 'ratio', min: 1, max: 60, default: 14, step: 1, description: 'Damping of the caption entrance spring (lower = bouncier).' },
  { key: 'spring_stiffness', label: 'Spring stiffness', unit: 'ratio', min: 20, max: 600, default: 180, step: 10, description: 'Stiffness of the caption entrance spring (higher = snappier).' },
];

export const PRESET_TOOL_SLUGS: Array<{ slug: string; presetId: string; label: string }> = [
  { slug: 'reels_tiktok_shorts', presetId: 'social.reels_tiktok_shorts', label: 'Reels / TikTok / Shorts' },
  { slug: 'youtube_landscape', presetId: 'social.youtube_landscape', label: 'YouTube Landscape' },
  { slug: 'square_feed', presetId: 'social.square_feed', label: 'Square Feed' },
  { slug: 'netflix', presetId: 'broadcast.netflix', label: 'Netflix Broadcast Delivery' },
  { slug: 'bbc', presetId: 'broadcast.bbc', label: 'BBC Broadcast Delivery' },
  { slug: 'dcmp', presetId: 'access.dcmp', label: 'DCMP Accessible Delivery' },
];

// Guardrails: these assertions fail fast at import time if a matrix edit breaks the contract.
if (XFADE_TRANSITIONS.length !== 56) throw new Error(`XFADE_TRANSITIONS must contain 56 entries (received ${XFADE_TRANSITIONS.length}).`);
if (new Set(XFADE_TRANSITIONS).size !== XFADE_TRANSITIONS.length) throw new Error('XFADE_TRANSITIONS contains duplicates.');
if (AUDIO_TRACK_PROPERTIES.length !== 20) throw new Error('AUDIO_TRACK_PROPERTIES must contain 20 entries.');
if (CAPTION_STYLE_NUMERIC_PROPERTIES.length !== 20) throw new Error('CAPTION_STYLE_NUMERIC_PROPERTIES must contain 20 entries.');
for (const table of [
  ['NUMERIC_CLIP_PROPERTIES', NUMERIC_CLIP_PROPERTIES.map((p) => p.key)],
  ['ENUM_CLIP_PROPERTIES', ENUM_CLIP_PROPERTIES.map((p) => p.key)],
  ['AUDIO_TRACK_PROPERTIES', AUDIO_TRACK_PROPERTIES.map((p) => p.key)],
  ['CAPTION_STYLE_NUMERIC_PROPERTIES', CAPTION_STYLE_NUMERIC_PROPERTIES.map((p) => p.key)],
] as Array<[string, string[]]>) {
  if (new Set(table[1]).size !== table[1].length) throw new Error(`${table[0]} contains duplicate property keys.`);
}
