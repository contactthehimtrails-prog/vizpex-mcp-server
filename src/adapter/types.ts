/**
 * Vendor-neutral project graph and patch protocol.
 *
 * A Vizpex editor (or any host) integrates by implementing `EditorAdapter`:
 *   getProjectGraph(), applyPatch(), getRevision(), rollback()
 * The optional methods unlock richer recovery tooling. All coordinates are
 * normalized [0..1] unless a property name ends in `_px`. All times are seconds.
 */

export type PropertyValue = number | string | boolean | null | number[] | string[] | Record<string, number | string | boolean | null>;
export type NumericProperties = Record<string, PropertyValue>;

export type TrackKind = 'video' | 'audio' | 'graphic' | 'caption';
export type MediaKind = 'video' | 'audio' | 'image' | 'title' | 'graphic' | 'generated';
export type Interpolation = 'linear' | 'hold' | 'bezier' | 'spring';
export type EasingTuple = [number, number, number, number];

export interface SpringConfig {
  damping: number;
  stiffness: number;
  mass?: number;
  overshootClamping?: boolean;
}

export interface Keyframe {
  id: string;
  property: string;
  /** Seconds relative to the clip start. */
  time_sec: number;
  value: PropertyValue;
  interpolation: Interpolation;
  easing?: EasingTuple;
  spring?: SpringConfig;
}

export interface Effect {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, PropertyValue>;
}

export interface Clip {
  id: string;
  name: string;
  media_path: string | null;
  media_kind: MediaKind;
  track_id: string;
  start_sec: number;
  end_sec: number;
  source_in_sec: number;
  source_out_sec: number;
  enabled: boolean;
  /** Transform, color, blend, audio, speed and compositing properties. */
  properties: NumericProperties;
  keyframes: Keyframe[];
  effects: Effect[];
  linked_clip_ids?: string[];
  proxy_path?: string | null;
}

export interface ClipInput {
  id?: string;
  name: string;
  media_path?: string | null;
  media_kind?: MediaKind;
  track_id?: string;
  start_sec: number;
  end_sec: number;
  source_in_sec?: number;
  source_out_sec?: number;
  enabled?: boolean;
  properties?: NumericProperties;
  keyframes?: Array<Omit<Keyframe, 'id'> & { id?: string }>;
  effects?: Array<Omit<Effect, 'id'> & { id?: string }>;
  linked_clip_ids?: string[];
  proxy_path?: string | null;
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  index: number;
  locked: boolean;
  muted: boolean;
  hidden: boolean;
  gain_db: number;
  pan: number;
  properties: NumericProperties;
  clips: Clip[];
}

export interface Marker {
  id: string;
  time_sec: number;
  name: string;
  comment?: string;
  color?: string;
  duration_sec?: number;
}

export interface Transition {
  id: string;
  type: string;
  from_clip_id: string;
  to_clip_id: string;
  start_sec: number;
  duration_sec: number;
  params: Record<string, PropertyValue>;
}

export interface Sequence {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration_sec: number;
  tracks: Track[];
  markers: Marker[];
  transitions: Transition[];
  in_point_sec: number | null;
  out_point_sec: number | null;
  backup_of?: string;
  created_at: string;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  sample_rate: number;
  channels: number;
  color_space: string;
  audio_target_lufs?: number;
  audio_true_peak_db?: number;
}

export interface CaptionCue {
  id: string;
  start_sec: number;
  end_sec: number;
  text: string;
  speaker?: string;
}

export interface CaptionStyle {
  font_family: string;
  font_size_px: number;
  font_weight: number;
  text_color: string;
  active_word_color: string;
  highlight_color: string;
  stroke_color: string;
  stroke_width_px: number;
  shadow_opacity: number;
  background_color: string;
  background_opacity: number;
  position_y_pct: number;
  max_width_pct: number;
  line_height: number;
  letter_spacing_px: number;
  word_spacing_px: number;
  words_per_page: number;
  uppercase: boolean;
  corner_radius_px: number;
  padding_x_px: number;
  padding_y_px: number;
  animation_duration_frames: number;
  spring_damping: number;
  spring_stiffness: number;
  [key: string]: string | number | boolean;
}

export interface CaptionTrack {
  id: string;
  sequence_id: string;
  name: string;
  language: string;
  cues: CaptionCue[];
}

export interface ProjectGraph {
  schema_version: '1.0';
  project_id: string;
  name: string;
  revision: number;
  active_sequence_id: string;
  settings: ProjectSettings;
  sequences: Sequence[];
  caption_tracks: CaptionTrack[];
  caption_style: CaptionStyle;
  created_at: string;
  updated_at: string;
}

export type EditorPatch =
  | { op: 'project.update_settings'; changes: Partial<ProjectSettings> }
  | { op: 'sequence.create'; name: string; width?: number; height?: number; fps?: number; id?: string }
  | { op: 'sequence.update'; sequence_id?: string; changes: Partial<Pick<Sequence, 'name' | 'width' | 'height' | 'fps'>> }
  | { op: 'sequence.delete'; sequence_id: string }
  | { op: 'sequence.activate'; sequence_id: string }
  | { op: 'sequence.duplicate'; sequence_id?: string; name?: string; id?: string }
  | {
      op: 'sequence.set_in_out';
      sequence_id?: string;
      in_point_sec?: number | null;
      out_point_sec?: number | null;
    }
  | { op: 'track.add'; sequence_id?: string; name: string; kind: TrackKind; index?: number; id?: string }
  | {
      op: 'track.update';
      track_id: string;
      sequence_id?: string;
      changes: Partial<Pick<Track, 'name' | 'locked' | 'muted' | 'hidden' | 'gain_db' | 'pan' | 'index'>> & {
        properties?: NumericProperties;
      };
    }
  | { op: 'track.remove'; track_id: string; sequence_id?: string }
  | { op: 'track.set_property'; track_id: string; sequence_id?: string; property: string; value: PropertyValue }
  | { op: 'clip.add'; sequence_id?: string; track_id?: string; clip: ClipInput }
  | {
      op: 'clip.update';
      clip_id: string;
      changes: Partial<
        Pick<Clip, 'name' | 'media_path' | 'start_sec' | 'end_sec' | 'source_in_sec' | 'source_out_sec' | 'enabled' | 'media_kind' | 'track_id'>
      >;
    }
  | { op: 'clip.remove'; clip_id: string }
  | { op: 'clip.move'; clip_id: string; start_sec: number; track_id?: string }
  | {
      op: 'clip.trim';
      clip_id: string;
      start_sec?: number;
      end_sec?: number;
      source_in_sec?: number;
      source_out_sec?: number;
    }
  | { op: 'clip.split'; clip_id: string; time_sec: number }
  | { op: 'clip.set_speed'; clip_id: string; speed: number; ripple?: boolean }
  | { op: 'clip.set_duration'; clip_id: string; duration_sec: number }
  | { op: 'clip.ripple_delete'; sequence_id?: string; clip_id?: string; start_sec?: number; end_sec?: number }
  | { op: 'clip.link_proxy'; clip_id: string; proxy_path: string }
  | { op: 'clip.set_property'; clip_id: string; property: string; value: PropertyValue }
  | { op: 'clip.nudge_property'; clip_id: string; property: string; delta: number; min?: number; max?: number }
  | { op: 'clip.reset_property'; clip_id: string; property: string }
  | {
      op: 'clip.add_effect';
      clip_id: string;
      effect: { type: string; params?: Record<string, PropertyValue>; enabled?: boolean; id?: string };
    }
  | { op: 'clip.remove_effect'; clip_id: string; effect_id: string }
  | {
      op: 'keyframe.set';
      clip_id: string;
      property: string;
      time_sec: number;
      value: PropertyValue;
      interpolation?: Interpolation;
      easing?: EasingTuple | string;
      spring?: SpringConfig;
    }
  | { op: 'keyframe.remove'; clip_id: string; property?: string; time_sec?: number; keyframe_id?: string }
  | { op: 'keyframe.clear'; clip_id: string; property?: string }
  | { op: 'keyframe.shift'; clip_id: string; property?: string; delta_sec: number }
  | { op: 'keyframe.scale_values'; clip_id: string; property: string; factor: number; offset?: number }
  | {
      op: 'keyframe.ease';
      clip_id: string;
      property: string;
      interpolation: Interpolation;
      easing?: EasingTuple | string;
    }
  | { op: 'marker.add'; sequence_id?: string; marker: Omit<Marker, 'id'> & { id?: string } }
  | { op: 'marker.remove'; sequence_id?: string; marker_id: string }
  | {
      op: 'transition.apply';
      sequence_id?: string;
      from_clip_id: string;
      to_clip_id?: string;
      type: string;
      duration_sec?: number;
      start_sec?: number;
      params?: Record<string, PropertyValue>;
    }
  | { op: 'transition.remove'; sequence_id?: string; transition_id: string }
  | {
      op: 'caption.replace';
      sequence_id?: string;
      cues: Array<Omit<CaptionCue, 'id'> & { id?: string }>;
      name?: string;
      language?: string;
    }
  | { op: 'caption.style'; changes: Partial<CaptionStyle> }
  | { op: 'media.relink'; old_path: string; new_path: string };

export type EditorPatchOp = EditorPatch['op'];

export interface AppliedChange {
  op: EditorPatchOp;
  target_id?: string;
  sequence_id?: string;
}

export interface ApplyPatchOptions {
  expectedRevision?: number;
  idempotencyKey?: string;
  source?: string;
}

export interface ApplyPatchResult {
  ok: true;
  revision: number;
  project_id: string;
  applied: number;
  operations: EditorPatchOp[];
  changes: AppliedChange[];
  replayed?: boolean;
}

export interface RollbackResult {
  ok: true;
  revision: number;
  project_id: string;
  restored_from: string;
  checkpoint_id: string;
}

export interface CheckpointInfo {
  id: string;
  label: string;
  created_at: string;
  revision: number;
  operation?: string;
  kind: 'auto' | 'manual' | 'redo';
}

export interface DryRunResult {
  ok: true;
  revision: number;
  would_change: boolean;
  applied: number;
  operations: EditorPatchOp[];
  summary: string[];
  preview: ProjectGraph;
}

export interface AdapterHealth {
  ok: boolean;
  backend: string;
  project_id?: string;
  project_name?: string;
  revision?: number;
  detail?: string;
}

export interface EditorAdapter {
  readonly kind?: string;
  getProjectGraph(): Promise<ProjectGraph>;
  applyPatch(patch: EditorPatch | EditorPatch[], options?: ApplyPatchOptions): Promise<ApplyPatchResult>;
  getRevision(): Promise<number>;
  rollback(checkpointId: string, options?: { expectedRevision?: number }): Promise<RollbackResult>;
  health?(): Promise<AdapterHealth>;
  listCheckpoints?(): Promise<CheckpointInfo[]>;
  createCheckpoint?(label?: string, options?: { expectedRevision?: number }): Promise<CheckpointInfo>;
  undo?(options?: { expectedRevision?: number }): Promise<RollbackResult>;
  redo?(options?: { expectedRevision?: number }): Promise<RollbackResult>;
  dryRun?(patch: EditorPatch | EditorPatch[], options?: { expectedRevision?: number }): Promise<DryRunResult>;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  font_family: 'Inter',
  font_size_px: 72,
  font_weight: 800,
  text_color: '#FFFFFF',
  active_word_color: '#FFE45C',
  highlight_color: '#FF3D81',
  stroke_color: '#08080A',
  stroke_width_px: 8,
  shadow_opacity: 0.45,
  shadow_offset_x_px: 0,
  shadow_offset_y_px: 4,
  shadow_blur_px: 12,
  background_color: '#0B0B0F',
  background_opacity: 0,
  position_y_pct: 66,
  max_width_pct: 78,
  line_height: 1.08,
  letter_spacing_px: 0,
  word_spacing_px: 0,
  words_per_page: 3,
  uppercase: true,
  corner_radius_px: 18,
  padding_x_px: 22,
  padding_y_px: 12,
  animation_duration_frames: 8,
  spring_damping: 14,
  spring_stiffness: 180,
};

export const DEFAULT_TRACK_PROPERTIES: NumericProperties = {
  highpass_hz: 0,
  lowpass_hz: 0,
  peq_freq_hz: 1000,
  peq_gain_db: 0,
  peq_q: 1,
  deesser: 0,
  denoise_db: 0,
  compressor_threshold_db: -18,
  compressor_ratio: 2,
  compressor_attack_ms: 10,
  compressor_release_ms: 120,
  limiter_ceiling_db: -1,
  duck_amount_db: -6,
  duck_attack_ms: 20,
  duck_release_ms: 220,
  stereo_width: 1,
  reverb_mix: 0,
  delay_ms: 0,
  exciter: 0,
  loudness_target_lufs: -14,
};
