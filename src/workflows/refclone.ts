import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  ApplyPatchResult,
  EditorAdapter,
  EditorPatch,
  ProjectGraph,
  PropertyValue,
} from '../adapter/types.js';
import type { FFmpegRunner, LoudnessAnalysis } from '../media/ffmpeg-runner.js';
import type { MediaProbe } from '../media/ffprobe.js';
import { runProcess, runProcessBuffer } from '../media/process.js';
import { pathExists, readJsonFile, writeJsonAtomic } from '../util/fs.js';
import { UncertainOutcomeError, VizpexError } from '../util/result.js';

export const REFCLONE_WORKFLOW_ID = 'reference-clone-master';
export const REFCLONE_WORKFLOW_VERSION = 2;
export const REFCLONE_REQUIRED_PASSES = 3;
export const REFCLONE_DIFF_TIMESTAMPS = 6;

export type RefCloneBeat = 'hook' | 'body' | 'cta';
export type Rgb = [number, number, number];

export interface RefCloneShot {
  index: number;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  beat: RefCloneBeat;
  avg_rgb: Rgb;
  hex: string;
  brightness: number;
  motion_score: number | null;
  /** True when the shot starts at a detected scene cut. */
  starts_at_cut: boolean;
}

export interface RefClonePaletteSwatch {
  time_sec: number;
  rgb: Rgb;
  hex: string;
}

export interface RefCloneTranscriptSegment {
  start_sec: number;
  end_sec: number;
  text: string;
}

export interface RefCloneTranscript {
  available: boolean;
  source: string | null;
  language: string | null;
  segments: RefCloneTranscriptSegment[];
  text_excerpt: string;
  word_count: number;
  error?: string;
}

export interface PhaseAAnalysis {
  analyzed_at: string;
  reference_path: string;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  has_video: boolean;
  has_audio: boolean;
  orientation: 'portrait' | 'landscape' | 'square' | 'none';
  video_codec: string | null;
  audio_codec: string | null;
  beats: Array<{ beat: RefCloneBeat; start_sec: number; end_sec: number }>;
  shots: RefCloneShot[];
  scene_cuts_sec: number[];
  scene_cut_threshold: number;
  palette: RefClonePaletteSwatch[];
  loudness: LoudnessAnalysis | null;
  transcript: RefCloneTranscript;
  deep_analysis: {
    available: boolean;
    script: string;
    error?: string;
    energy_profile?: unknown;
    recommendations?: string[];
    raw_summary?: Record<string, unknown>;
  };
  summary: string;
}

export interface RemotionCompositionSpec {
  id: 'HookAndCTACard' | 'KineticCaptions' | 'LayeredSubjectScene' | 'SpringCameraShowcase' | string;
  props: Record<string, unknown>;
}

export type RoutingBlock = 'shot' | 'transition' | 'hook' | 'captions' | 'subject' | 'cta' | 'audio';

export interface RoutingItem {
  id: string;
  route: 'editor' | 'remotion';
  block: RoutingBlock;
  beat: RefCloneBeat;
  start_sec: number;
  end_sec: number;
  reason: string;
  operation?: string;
  shot_index?: number;
  composition?: RemotionCompositionSpec;
  output_hint?: string;
}

export interface PhaseBPlan {
  planned_at: string;
  strategy: 'hybrid';
  items: RoutingItem[];
  counts: { total: number; editor: number; remotion: number; shots: number; transitions: number; captions: number };
  notes: string[];
  remotion_render_queue: Array<{ item_id: string; composition: RemotionCompositionSpec; suggested_output: string }>;
  applied: boolean;
  applied_at?: string;
  applied_revision?: number;
  applied_idempotency_key_hash?: string;
  target_sequence_id?: string;
}

export interface RefCloneDiffRow {
  time_sec: number;
  ref_avg_rgb: Rgb;
  out_avg_rgb: Rgb;
  color_distance: number;
  mean_abs_diff: number | null;
}

export interface RefCloneDiffPass {
  pass: number;
  created_at: string;
  output_video: string;
  diff_sheet_path: string;
  latest_diff_sheet_path: string;
  timestamps_sec: number[];
  rows: RefCloneDiffRow[];
  mean_abs_diff: number | null;
  mean_color_distance: number;
  renderer: 'pillow' | 'ffmpeg-fallback';
  notes?: string;
}

export interface RefCloneSession {
  schema_version: '2.0';
  workflow: typeof REFCLONE_WORKFLOW_ID;
  workflow_version: typeof REFCLONE_WORKFLOW_VERSION;
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  goal: string;
  reference_path: string;
  output_video_path: string | null;
  preset: string;
  artifacts_dir: string;
  phase: 'A' | 'B' | 'C' | 'complete';
  status: 'in_progress' | 'complete' | 'aborted';
  phase_a: PhaseAAnalysis | null;
  phase_b: PhaseBPlan | null;
  phase_c: {
    passes: RefCloneDiffPass[];
    required_passes: typeof REFCLONE_REQUIRED_PASSES;
    timestamps_per_pass: typeof REFCLONE_DIFF_TIMESTAMPS;
    latest_diff_sheet: string | null;
    completed_at?: string;
  };
  aborted_at?: string;
}

export interface RefCloneSessionSummary {
  id: string;
  name: string;
  goal: string;
  reference_path: string;
  phase: RefCloneSession['phase'];
  status: RefCloneSession['status'];
  created_at: string;
  updated_at: string;
  diff_passes_completed: number;
  required_passes: number;
  target_sequence_id: string | null;
  latest_diff_sheet: string | null;
}

export interface RefCloneManagerOptions {
  stateDir: string;
  ffmpeg: FFmpegRunner;
  pythonPath: string;
  scriptsDir: string;
  now?: () => Date;
}

const DEEP_ANALYSIS_TIMEOUT_MS = 180_000;
const DEEP_ANALYSIS_TRANSCRIBE_TIMEOUT_MS = 900_000;

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function rgbDistance(a: Rgb, b: Rgb): number {
  return round(Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2), 3);
}

function normalizeRgb(input: unknown): Rgb {
  if (Array.isArray(input) && input.length >= 3) {
    const [r, g, b] = input.map((v) => Number(v));
    if ([r, g, b].every((v) => Number.isFinite(v))) return [clamp(Math.round(r!), 0, 255), clamp(Math.round(g!), 0, 255), clamp(Math.round(b!), 0, 255)];
  }
  return [0, 0, 0];
}

function hashKey(key: string): string {
  // Non-cryptographic short fingerprint; the key itself is never persisted in clear.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < key.length; i += 1) {
    const ch = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

function beatRanges(durationSec: number): Array<{ beat: RefCloneBeat; start_sec: number; end_sec: number }> {
  const dur = Math.max(0.1, durationSec);
  if (dur <= 6) {
    const hookEnd = round(dur * 0.3);
    const ctaStart = round(dur * 0.75);
    return [
      { beat: 'hook', start_sec: 0, end_sec: hookEnd },
      { beat: 'body', start_sec: hookEnd, end_sec: ctaStart },
      { beat: 'cta', start_sec: ctaStart, end_sec: round(dur) },
    ];
  }
  const hookEnd = Math.min(4, Math.max(2.5, round(dur * 0.12)));
  const ctaStart = Math.max(hookEnd + 0.5, round(dur * 0.8));
  return [
    { beat: 'hook', start_sec: 0, end_sec: hookEnd },
    { beat: 'body', start_sec: hookEnd, end_sec: ctaStart },
    { beat: 'cta', start_sec: ctaStart, end_sec: round(dur) },
  ];
}

function beatFor(timeSec: number, beats: Array<{ beat: RefCloneBeat; start_sec: number; end_sec: number }>): RefCloneBeat {
  for (const range of beats) {
    if (timeSec >= range.start_sec - 1e-6 && timeSec < range.end_sec - 1e-6) return range.beat;
  }
  return 'body';
}

/** Build shot boundaries from detected scene cuts, merging noise and capping the shot count. */
export function buildShotBoundaries(cuts: number[], durationSec: number, minShotSec = 0.4, maxShots = 16): number[] {
  const duration = Math.max(0.1, round(durationSec));
  const minShot = Math.max(0.25, minShotSec);
  const candidates = cuts
    .map((c) => round(c))
    .filter((c) => c > minShot && c < duration - minShot)
    .sort((a, b) => a - b);
  const boundaries: number[] = [0];
  for (const cut of candidates) {
    if (cut - boundaries[boundaries.length - 1]! >= minShot && duration - cut >= minShot) boundaries.push(cut);
  }
  boundaries.push(duration);
  while (boundaries.length - 1 > maxShots) {
    let mergeAt = 1;
    let smallest = Infinity;
    for (let i = 1; i < boundaries.length - 1; i += 1) {
      const span = boundaries[i + 1]! - boundaries[i - 1]!;
      if (span < smallest) {
        smallest = span;
        mergeAt = i;
      }
    }
    boundaries.splice(mergeAt, 1);
  }
  return boundaries;
}

/** Pure Phase B planner: deterministic hybrid routing for a session that completed Phase A. */
export function buildRoutingPlan(session: RefCloneSession): PhaseBPlan {
  const analysis = session.phase_a;
  if (!analysis) throw new VizpexError('PHASE_A_REQUIRED', 'Run Phase A reference analysis before planning Phase B.');
  const items: RoutingItem[] = [];
  const beats = analysis.beats;
  const hookEnd = beats.find((b) => b.beat === 'hook')?.end_sec ?? Math.min(3, analysis.duration_sec);
  const ctaRange = beats.find((b) => b.beat === 'cta') ?? { beat: 'cta' as const, start_sec: Math.max(0, analysis.duration_sec - 3), end_sec: analysis.duration_sec };
  const primaryHex = analysis.palette[0] ? rgbToHex(analysis.palette[0].rgb) : '#FF3D81';
  const secondaryHex = analysis.palette[2] ? rgbToHex(analysis.palette[2].rgb) : '#FFE45C';
  const width = analysis.width || 1080;
  const height = analysis.height || 1920;
  const fps = Math.max(1, Math.round(analysis.fps || 30));

  // Editor-routed picture assembly: one clip per shot.
  analysis.shots.forEach((shot, index) => {
    items.push({
      id: `editor_shot_${String(index + 1).padStart(2, '0')}`,
      route: 'editor',
      block: 'shot',
      beat: shot.beat,
      start_sec: shot.start_sec,
      end_sec: shot.end_sec,
      shot_index: shot.index,
      reason: `Shot ${shot.index} (${round(shot.end_sec - shot.start_sec, 2)}s) is placed on the editor timeline as a reference-matched clip so cuts, trims and grading stay deterministic in the adapter.`,
      operation: 'clip.add',
    });
  });

  // Editor-routed transitions at every detected cut so the edit rhythm matches the reference.
  const cutSet = new Set(analysis.scene_cuts_sec.map((c) => round(c, 2)));
  analysis.shots.forEach((shot, index) => {
    if (index === 0) return;
    const atCut = shot.starts_at_cut || [...cutSet].some((c) => Math.abs(c - shot.start_sec) <= 0.12);
    if (!atCut) return;
    const fast = shot.duration_sec < 1.2 || (analysis.shots[index - 1]?.duration_sec ?? 2) < 1.2;
    items.push({
      id: `editor_transition_${String(index).padStart(2, '0')}`,
      route: 'editor',
      block: 'transition',
      beat: shot.beat,
      start_sec: shot.start_sec,
      end_sec: Math.min(shot.end_sec, shot.start_sec + 0.35),
      shot_index: shot.index,
      reason: `Scene cut at ${shot.start_sec}s gets a ${fast ? 'snappy zoomin' : 'smooth fade'} transition (duration 0.3s) matching the reference pacing.`,
      operation: 'transition.apply',
    });
  });

  // Remotion-routed hook overlay (first beat).
  const hookDurationInFrames = Math.max(1, Math.round(hookEnd * fps));
  items.push({
    id: 'remotion_hook_card',
    route: 'remotion',
    block: 'hook',
    beat: 'hook',
    start_sec: 0,
    end_sec: hookEnd,
    reason: 'Procedural motion card for the hook: pixel-exact typography, spring entrance and palette-matched accent that would be fragile as hand-keyframed editor layers.',
    composition: {
      id: 'HookAndCTACard',
      props: {
        variant: 'hook',
        headline: (session.goal || session.name || 'REFERENCE CLONE').toUpperCase().slice(0, 42),
        subline: `Matched to reference pacing · ${round(analysis.duration_sec, 1)}s · ${fps} fps`,
        accentColor: primaryHex,
        secondaryColor: secondaryHex,
        width,
        height,
        fps,
        durationInFrames: hookDurationInFrames,
      },
    },
    output_hint: 'hook_card.mov',
  });

  // Remotion-routed kinetic captions when a transcript is available.
  let captionsCount = 0;
  if (analysis.transcript.available && analysis.transcript.segments.length > 0) {
    const segments = analysis.transcript.segments.slice(0, 120).map((seg) => ({
      start_sec: seg.start_sec,
      end_sec: seg.end_sec,
      text: seg.text,
    }));
    const captionEnd = Math.max(...segments.map((s) => s.end_sec));
    items.push({
      id: 'remotion_kinetic_captions',
      route: 'remotion',
      block: 'captions',
      beat: 'body',
      start_sec: segments[0]!.start_sec,
      end_sec: Math.min(analysis.duration_sec, captionEnd),
      reason: 'Kinetic word-by-word captions are generated procedurally in Remotion from the reference transcript; one to three words per line with the reference palette highlight.',
      composition: {
        id: 'KineticCaptions',
        props: {
          cues: segments,
          accentColor: primaryHex,
          secondaryColor: secondaryHex,
          wordsPerPage: 3,
          width,
          height,
          fps,
          durationInFrames: Math.max(1, Math.round(Math.min(analysis.duration_sec, captionEnd) * fps)),
        },
      },
      output_hint: 'kinetic_captions.mov',
    });
    captionsCount = 1;
  }

  // Remotion-routed layered subject accent using the sampled reference palette.
  const subjectStart = beats.find((b) => b.beat === 'body')?.start_sec ?? hookEnd;
  const subjectEnd = Math.max(subjectStart + 0.5, Math.min(subjectStart + 2.5, ctaRange.start_sec));
  items.push({
    id: 'remotion_layered_subject',
    route: 'remotion',
    block: 'subject',
    beat: 'body',
    start_sec: round(subjectStart),
    end_sec: round(subjectEnd),
    reason: 'LayeredSubjectScene composites parallax shapes and the sampled reference palette for the body accent beat; procedural layers stay crisp at every resolution.',
    composition: {
      id: 'LayeredSubjectScene',
      props: {
        palette: analysis.palette.slice(0, 4).map((swatch) => swatch.hex),
        title: (session.name || 'Vizpex clone').slice(0, 28),
        caption: 'Hybrid route · Remotion layer',
        width,
        height,
        fps,
        durationInFrames: Math.max(1, Math.round((round(subjectEnd) - round(subjectStart)) * fps)),
      },
    },
    output_hint: 'layered_subject.mov',
  });

  // Remotion-routed CTA overlay (final beat).
  const ctaDuration = Math.max(0.5, ctaRange.end_sec - ctaRange.start_sec);
  items.push({
    id: 'remotion_cta_card',
    route: 'remotion',
    block: 'cta',
    beat: 'cta',
    start_sec: ctaRange.start_sec,
    end_sec: ctaRange.end_sec,
    reason: 'End-of-video call-to-action card with a spring-animated pill and handle, matching the reference CTA timing window.',
    composition: {
      id: 'HookAndCTACard',
      props: {
        variant: 'cta',
        headline: 'FOLLOW FOR MORE',
        subline: '@vizpex',
        accentColor: secondaryHex,
        secondaryColor: primaryHex,
        width,
        height,
        fps,
        durationInFrames: Math.max(1, Math.round(ctaDuration * fps)),
      },
    },
    output_hint: 'cta_card.mov',
  });

  const editor = items.filter((item) => item.route === 'editor');
  const remotion = items.filter((item) => item.route === 'remotion');
  const plan: PhaseBPlan = {
    planned_at: new Date().toISOString(),
    strategy: 'hybrid',
    items,
    counts: {
      total: items.length,
      editor: editor.length,
      remotion: remotion.length,
      shots: analysis.shots.length,
      transitions: editor.filter((i) => i.block === 'transition').length,
      captions: captionsCount,
    },
    notes: [
      'Editor route: deterministic timeline patches (clips, transitions, markers, captions) applied through the EditorAdapter with expected_revision.',
      'Remotion route: procedural motion graphics rendered locally with Chromium; compositions are listed in remotion_render_queue.',
      analysis.transcript.available
        ? 'Transcript available: captions are routed to Remotion KineticCaptions.'
        : 'No transcript: captions stay optional. Import captions to the editor or run transcription first.',
      'Phase C requires three side-by-side diff passes (left = reference, right = output, six timestamps each).',
    ],
    remotion_render_queue: remotion.map((item) => ({
      item_id: item.id,
      composition: item.composition!,
      suggested_output: item.output_hint ?? `${item.id}.mov`,
    })),
    applied: false,
  };
  return plan;
}

function sessionSummary(session: RefCloneSession): RefCloneSessionSummary {
  return {
    id: session.id,
    name: session.name,
    goal: session.goal,
    reference_path: session.reference_path,
    phase: session.phase,
    status: session.status,
    created_at: session.created_at,
    updated_at: session.updated_at,
    diff_passes_completed: session.phase_c.passes.length,
    required_passes: session.phase_c.required_passes,
    target_sequence_id: session.phase_b?.target_sequence_id ?? null,
    latest_diff_sheet: session.phase_c.latest_diff_sheet,
  };
}

/** Describe the next required step for a session. */
export function describeNextStep(session: RefCloneSession): { next_tool: string | null; instruction: string } {
  if (session.status === 'aborted') {
    return { next_tool: null, instruction: 'This session was aborted. Start a new reference-clone session to continue.' };
  }
  if (!session.phase_a) {
    return {
      next_tool: 'vizpex.workflows.refclone.analyze',
      instruction: `Phase A: run deep reference analysis on ${session.reference_path} (shots, cuts, palette, loudness, optional transcript).`,
    };
  }
  if (!session.phase_b) {
    return {
      next_tool: 'vizpex.workflows.refclone.plan',
      instruction: 'Phase B: build the hybrid routing plan (Remotion compositions + editor patches).',
    };
  }
  if (!session.phase_b.applied) {
    return {
      next_tool: 'vizpex.workflows.refclone.apply_plan',
      instruction: 'Review the Phase B plan and source choice with the user. Only after explicit approval to place the reference itself, call vizpex.workflows.refclone.apply_plan with confirm_reference_assembly and expected_revision. Suggested transitions require separate opt-in; Remotion renders remain queued.',
    };
  }
  const passes = session.phase_c.passes.length;
  if (passes < session.phase_c.required_passes) {
    return {
      next_tool: 'vizpex.workflows.refclone.diff_pass',
      instruction: `Phase C pass ${passes + 1}/${session.phase_c.required_passes}: render the output cut, then call vizpex.workflows.refclone.diff_pass with output_video. Each pass writes visual_diff.jpg (LEFT reference, RIGHT output, 6 timestamps). Review it and fix differences before the next pass.`,
    };
  }
  return {
    next_tool: null,
    instruction: 'Workflow complete: 3 diff passes recorded. Review the latest visual_diff.jpg, then deliver with vizpex.workflows.export_for_preset (or the preset-scoped vizpex.presets.export_* tools) and audit the result with vizpex.presets.audit.',
  };
}

export interface StartRefCloneInput {
  reference_path: string;
  goal?: string;
  name?: string;
  preset?: string;
  output_video_path?: string;
}

export interface AnalyzeOptions {
  /** Run scripts/deep_ref_analyze.py (default true). */
  deep?: boolean;
  /** Ask deep_ref_analyze.py to transcribe audio with faster-whisper when installed. */
  transcribe?: boolean;
  model?: string;
  sceneThreshold?: number;
  /** Number of palette swatches to sample (default 6). */
  paletteSamples?: number;
}

export interface ApplyPlanOptions {
  adapter: EditorAdapter;
  expectedRevision: number;
  idempotencyKey: string;
  source?: string;
  sequenceId?: string;
  name?: string;
  /** Confirms the operator reviewed the plan and explicitly wants the reference itself placed on the timeline. */
  confirmReferenceAssembly?: boolean;
  /** Optional heuristically suggested transitions; not applied unless explicitly selected. */
  includeSuggestedTransitions?: boolean;
}

export interface ApplyPlanResult {
  session: RefCloneSession;
  sequence_id: string;
  patches: EditorPatch[];
  applied: ApplyPatchResult;
  graph: ProjectGraph;
  remotion_render_queue: PhaseBPlan['remotion_render_queue'];
}

export interface DiffPassOptions {
  outputVideo?: string;
  timestampsSec?: number[];
  notes?: string;
}

export interface DiffPassResult {
  session: RefCloneSession;
  pass: RefCloneDiffPass;
  passes_completed: number;
  passes_remaining: number;
  complete: boolean;
  next: { next_tool: string | null; instruction: string };
}

const FONT_CANDIDATES = [
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  'C:\\Windows\\Fonts\\arialbd.ttf',
];

function escapeDrawtext(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, '').replace(/:/g, '\\:').replace(/,/g, '\\,').replace(/%/g, '\\%');
}

function filterPath(path: string): string {
  return `'${path.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`;
}

/**
 * Persistent reference-clone-master v2 workflow manager.
 *
 * Sessions live under `<stateDir>/refclone/sessions/<id>.json`; rendered frames
 * and diff sheets live under `<stateDir>/refclone/artifacts/<id>/`.
 */
export class RefCloneManager {
  readonly stateDir: string;
  readonly sessionsDir: string;
  readonly artifactsRoot: string;
  readonly ffmpeg: FFmpegRunner;
  readonly pythonPath: string;
  readonly scriptsDir: string;
  private readonly now: () => Date;

  constructor(options: RefCloneManagerOptions) {
    this.stateDir = options.stateDir;
    this.sessionsDir = join(options.stateDir, 'refclone', 'sessions');
    this.artifactsRoot = join(options.stateDir, 'refclone', 'artifacts');
    this.ffmpeg = options.ffmpeg;
    this.pythonPath = options.pythonPath;
    this.scriptsDir = options.scriptsDir;
    this.now = options.now ?? (() => new Date());
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private sessionPath(id: string): string {
    if (!/^[a-z0-9_]+$/i.test(id)) throw new VizpexError('INVALID_SESSION_ID', `Invalid reference-clone session id "${id}".`);
    return join(this.sessionsDir, `${id}.json`);
  }

  private async save(session: RefCloneSession): Promise<void> {
    session.updated_at = this.iso();
    await writeJsonAtomic(this.sessionPath(session.id), session);
  }

  async get(id: string): Promise<RefCloneSession> {
    const path = this.sessionPath(id);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      throw new VizpexError('REFCLONE_SESSION_NOT_FOUND', `Reference-clone session "${id}" was not found. Call vizpex.workflows.refclone.list to see sessions.`);
    }
    const parsed = JSON.parse(raw) as RefCloneSession;
    if (parsed.workflow !== REFCLONE_WORKFLOW_ID || parsed.workflow_version !== REFCLONE_WORKFLOW_VERSION) {
      throw new VizpexError('REFCLONE_SESSION_INCOMPATIBLE', `Session "${id}" was created by an incompatible workflow version.`);
    }
    return parsed;
  }

  async list(): Promise<RefCloneSessionSummary[]> {
    let names: string[];
    try {
      names = await readdir(this.sessionsDir);
    } catch {
      return [];
    }
    const sessions: RefCloneSession[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const session = await readJsonFile<RefCloneSession | null>(join(this.sessionsDir, name), null);
      if (session && session.workflow === REFCLONE_WORKFLOW_ID) sessions.push(session);
    }
    sessions.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
    return sessions.map(sessionSummary);
  }

  async create(input: StartRefCloneInput): Promise<RefCloneSession> {
    const referencePath = resolve(input.reference_path);
    if (!(await pathExists(referencePath))) {
      throw new VizpexError('REFERENCE_NOT_FOUND', `Reference video not found: ${referencePath}`);
    }
    const id = `rc_${randomBytes(4).toString('hex')}`;
    const now = this.iso();
    const session: RefCloneSession = {
      schema_version: '2.0',
      workflow: REFCLONE_WORKFLOW_ID,
      workflow_version: REFCLONE_WORKFLOW_VERSION,
      id,
      created_at: now,
      updated_at: now,
      name: (input.name ?? `Reference clone ${id}`).trim(),
      goal: (input.goal ?? '').trim(),
      reference_path: referencePath,
      output_video_path: input.output_video_path ? resolve(input.output_video_path) : null,
      preset: input.preset ?? 'social.reels_tiktok_shorts',
      artifacts_dir: join(this.artifactsRoot, id),
      phase: 'A',
      status: 'in_progress',
      phase_a: null,
      phase_b: null,
      phase_c: {
        passes: [],
        required_passes: REFCLONE_REQUIRED_PASSES,
        timestamps_per_pass: REFCLONE_DIFF_TIMESTAMPS,
        latest_diff_sheet: null,
      },
    };
    await mkdir(session.artifacts_dir, { recursive: true });
    await this.save(session);
    return session;
  }

  /** Sample the average colour of a single frame (pure FFmpeg, 1×1 area downscale). */
  async sampleFrameRgb(inputPath: string, timeSec: number): Promise<Rgb> {
    try {
      const result = await runProcessBuffer(
        this.ffmpeg.ffmpegPath,
        ['-v', 'error', '-ss', Math.max(0, timeSec).toFixed(3), '-i', inputPath, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { timeoutMs: 30_000, maxBufferBytes: 1024 * 1024 },
      );
      return normalizeRgb([...result.stdout.subarray(0, 3)]);
    } catch {
      return [0, 0, 0];
    }
  }

  private async runDeepScript(
    referencePath: string,
    outPath: string,
    options: { transcribe: boolean; model?: string },
  ): Promise<PhaseAAnalysis['deep_analysis'] & { data?: Record<string, unknown> }> {
    const script = join(this.scriptsDir, 'deep_ref_analyze.py');
    if (!(await pathExists(script))) {
      return { available: false, script, error: `Deep analysis script not found at ${script}.` };
    }
    const args = [script, '--input', referencePath, '--out', outPath, '--ffmpeg', this.ffmpeg.ffmpegPath, '--ffprobe', this.ffmpeg.ffprobePath];
    if (options.transcribe) args.push('--transcribe');
    if (options.model) args.push('--model', options.model);
    try {
      await runProcess(this.pythonPath, args, { timeoutMs: options.transcribe ? DEEP_ANALYSIS_TRANSCRIBE_TIMEOUT_MS : DEEP_ANALYSIS_TIMEOUT_MS });
      const data = await readJsonFile<Record<string, unknown> | null>(outPath, null);
      if (!data || data.ok !== true) {
        return { available: false, script, error: 'deep_ref_analyze.py did not produce a valid analysis file.' };
      }
      return {
        available: true,
        script,
        ...(data.energy_profile !== undefined ? { energy_profile: data.energy_profile } : {}),
        ...(Array.isArray(data.recommendations) ? { recommendations: data.recommendations.map((item) => String(item)) } : {}),
        raw_summary: {
          shots: Array.isArray(data.shots) ? (data.shots as unknown[]).length : 0,
          has_loudness: data.loudness !== null && data.loudness !== undefined,
          has_transcript: Boolean((data.transcript as { available?: boolean } | undefined)?.available),
        },
        data,
      };
    } catch (error) {
      return { available: false, script, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async analyze(sessionId: string, options: AnalyzeOptions = {}): Promise<RefCloneSession> {
    const session = await this.get(sessionId);
    if (session.status === 'aborted') throw new VizpexError('REFCLONE_SESSION_ABORTED', 'Cannot analyze an aborted session.');
    const referencePath = session.reference_path;
    if (!(await pathExists(referencePath))) {
      throw new VizpexError('REFERENCE_NOT_FOUND', `Reference video not found: ${referencePath}`);
    }
    const probe: MediaProbe = await this.ffmpeg.probe(referencePath);
    if (!probe.video) throw new VizpexError('REFERENCE_HAS_NO_VIDEO', 'Phase A requires a reference file with a video stream.');
    const duration = round(probe.duration_sec > 0 ? probe.duration_sec : 1);
    const fps = round(probe.video.fps > 0 ? probe.video.fps : 30, 3);
    const threshold = clamp(options.sceneThreshold ?? 0.3, 0.05, 0.95);

    let cuts: number[] = [];
    let cutsError: string | null = null;
    try {
      const scene = await this.ffmpeg.detectSceneCuts(referencePath, { threshold });
      cuts = scene.cuts_sec;
    } catch (error) {
      cutsError = error instanceof Error ? error.message : String(error);
    }

    let loudness: LoudnessAnalysis | null = null;
    if (probe.has_audio) {
      try {
        loudness = await this.ffmpeg.analyzeLoudness(referencePath);
      } catch {
        loudness = null;
      }
    }

    const beats = beatRanges(duration);
    const boundaries = buildShotBoundaries(cuts, duration);
    const paletteSamples = clamp(Math.round(options.paletteSamples ?? 6), 2, 12);
    const paletteTimes = Array.from({ length: paletteSamples }, (_, index) => round(((index + 0.5) / paletteSamples) * duration, 3));
    const palette: RefClonePaletteSwatch[] = [];
    for (const t of paletteTimes) {
      const rgb = await this.sampleFrameRgb(referencePath, Math.min(t, Math.max(0, duration - 0.05)));
      palette.push({ time_sec: t, rgb, hex: rgbToHex(rgb) });
    }

    const outJson = join(session.artifacts_dir, 'deep_ref_analysis.json');
    let deep: PhaseAAnalysis['deep_analysis'] = { available: false, script: join(this.scriptsDir, 'deep_ref_analyze.py'), error: 'skipped' };
    let deepData: Record<string, unknown> | null = null;
    if (options.deep !== false) {
      const { data, ...summary } = await this.runDeepScript(referencePath, outJson, {
        transcribe: options.transcribe === true,
        model: options.model,
      });
      deep = summary;
      deepData = data ?? null;
    }

    // Motion scores from the deep script when present (keyed by rounded start time).
    const motionByStart = new Map<string, number>();
    if (deepData && Array.isArray(deepData.shots)) {
      for (const rawShot of deepData.shots as Array<Record<string, unknown>>) {
        const start = Number(rawShot.start_sec);
        const motion = Number(rawShot.motion_score);
        if (Number.isFinite(start) && Number.isFinite(motion)) motionByStart.set(start.toFixed(2), motion);
      }
    }

    const cutRounded = new Set(cuts.map((c) => round(c, 2)));
    const shots: RefCloneShot[] = [];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const start = boundaries[i]!;
      const end = boundaries[i + 1]!;
      const mid = Math.min(duration - 0.05, round((start + end) / 2, 3));
      const rgb = await this.sampleFrameRgb(referencePath, Math.max(0, mid));
      const brightness = Math.round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) * 10) / 10;
      const startsAtCut = i > 0 && [...cutRounded].some((c) => Math.abs(c - start) <= 0.12);
      shots.push({
        index: i + 1,
        start_sec: start,
        end_sec: end,
        duration_sec: round(end - start, 3),
        beat: beatFor(start, beats),
        avg_rgb: rgb,
        hex: rgbToHex(rgb),
        brightness,
        motion_score: motionByStart.get(start.toFixed(2)) ?? null,
        starts_at_cut: startsAtCut,
      });
    }

    // Transcript (only when the deep script ran with transcription and faster-whisper was available).
    let transcript: RefCloneTranscript = {
      available: false,
      source: null,
      language: null,
      segments: [],
      text_excerpt: '',
      word_count: 0,
    };
    const rawTranscript = deepData?.transcript as Record<string, unknown> | undefined;
    if (rawTranscript && rawTranscript.available === true && Array.isArray(rawTranscript.segments)) {
      const segments = (rawTranscript.segments as Array<Record<string, unknown>>)
        .map((seg) => ({
          start_sec: round(Number(seg.start_sec)),
          end_sec: round(Number(seg.end_sec)),
          text: String(seg.text ?? '').trim(),
        }))
        .filter((seg) => seg.text !== '' && Number.isFinite(seg.start_sec) && Number.isFinite(seg.end_sec) && seg.end_sec > seg.start_sec);
      const fullText = segments.map((seg) => seg.text).join(' ');
      transcript = {
        available: segments.length > 0,
        source: String(rawTranscript.source ?? 'faster-whisper'),
        language: rawTranscript.language ? String(rawTranscript.language) : null,
        segments,
        text_excerpt: fullText.slice(0, 400),
        word_count: fullText.split(/\s+/).filter(Boolean).length,
      };
    } else if (options.transcribe && rawTranscript && typeof rawTranscript.error === 'string') {
      transcript.error = rawTranscript.error;
    }

    const portrait = probe.video.height > probe.video.width;
    const orientation: PhaseAAnalysis['orientation'] = probe.video.height === probe.video.width ? 'square' : portrait ? 'portrait' : 'landscape';
    const summaryParts = [
      `${round(duration, 2)}s ${orientation} ${probe.video.width}×${probe.video.height} @ ${fps} fps`,
      `${shots.length} shot(s), ${cuts.length} scene cut(s)`,
      loudness ? `integrated ${Number.isFinite(loudness.input_i) ? `${round(loudness.input_i, 1)} LUFS` : 'n/a'}` : 'no audio measured',
      transcript.available ? `${transcript.segments.length} transcript segment(s)` : options.transcribe ? 'transcript unavailable' : 'transcript not requested',
      deep.available ? 'deep script ok' : `deep script ${deep.error ?? 'unavailable'}`,
    ];
    if (cutsError) summaryParts.push('scene detection failed');

    session.phase_a = {
      analyzed_at: this.iso(),
      reference_path: referencePath,
      duration_sec: duration,
      width: probe.video.width,
      height: probe.video.height,
      fps,
      has_video: true,
      has_audio: probe.has_audio,
      orientation,
      video_codec: probe.video.codec_name,
      audio_codec: probe.audio?.codec_name ?? null,
      beats,
      shots,
      scene_cuts_sec: cuts.map((c) => round(c)),
      scene_cut_threshold: threshold,
      palette,
      loudness,
      transcript,
      deep_analysis: deep,
      summary: summaryParts.join('; ') + '.',
    };
    session.phase = 'B';
    // A fresh analysis invalidates a stale plan.
    session.phase_b = null;
    await this.save(session);
    return session;
  }

  async setOutput(sessionId: string, outputVideoPath: string): Promise<RefCloneSession> {
    const session = await this.get(sessionId);
    const resolved = resolve(outputVideoPath);
    if (!(await pathExists(resolved))) throw new VizpexError('OUTPUT_VIDEO_NOT_FOUND', `Output video not found: ${resolved}`);
    session.output_video_path = resolved;
    await this.save(session);
    return session;
  }

  async plan(sessionId: string): Promise<RefCloneSession> {
    const session = await this.get(sessionId);
    if (session.status === 'aborted') throw new VizpexError('REFCLONE_SESSION_ABORTED', 'Cannot plan an aborted session.');
    if (!session.phase_a) throw new VizpexError('PHASE_A_REQUIRED', 'Run vizpex.workflows.refclone.analyze first: Phase B needs the Phase A reference analysis.');
    if (session.phase_b?.applied) throw new VizpexError('PHASE_B_ALREADY_APPLIED', 'The routing plan was already applied. Create a new session to re-plan, or run Phase C diff passes.');
    session.phase_b = buildRoutingPlan(session);
    session.phase = 'B';
    await this.save(session);
    return session;
  }

  /**
   * Turn the editor-routed items of the Phase B plan into adapter patches and
   * apply them atomically with optimistic concurrency.
   */
  async applyPlan(sessionId: string, options: ApplyPlanOptions): Promise<ApplyPlanResult> {
    const session = await this.get(sessionId);
    if (session.status === 'aborted') throw new VizpexError('REFCLONE_SESSION_ABORTED', 'Cannot apply the plan of an aborted session.');
    const analysis = session.phase_a;
    const plan = session.phase_b;
    if (!analysis) throw new VizpexError('PHASE_A_REQUIRED', 'Run vizpex.workflows.refclone.analyze first.');
    if (!plan) throw new VizpexError('PHASE_B_NOT_PLANNED', 'Call vizpex.workflows.refclone.plan before apply_plan.');
    if (options.confirmReferenceAssembly !== true) {
      throw new VizpexError(
        'REFERENCE_ASSEMBLY_CONFIRMATION_REQUIRED',
        'Review the Phase B plan first. This operation places the reference video itself on the timeline, not a separately sourced asset library. Explicitly confirm reference assembly before applying.',
      );
    }
    if (!(await pathExists(analysis.reference_path))) {
      throw new VizpexError('REFERENCE_NOT_FOUND', 'The reviewed reference file is no longer available. Re-check the source before applying.');
    }
    const reviewedShots = plan.items.filter((item) => item.block === 'shot').sort((a, b) => a.start_sec - b.start_sec);
    if (reviewedShots.length === 0 || !Number.isFinite(analysis.duration_sec) || analysis.duration_sec <= 0) {
      throw new VizpexError('REFCLONE_PLAN_INVALID', 'The reviewed plan has no valid source shots or source duration.');
    }
    const shotIds = new Set<number>();
    let previousEnd = 0;
    for (const shot of reviewedShots) {
      if (!Number.isInteger(shot.shot_index) || (shot.shot_index ?? 0) < 1 || shotIds.has(shot.shot_index!) ||
          !Number.isFinite(shot.start_sec) || !Number.isFinite(shot.end_sec) ||
          shot.start_sec < previousEnd - 1e-6 || shot.end_sec <= shot.start_sec ||
          shot.end_sec > analysis.duration_sec + 1e-6) {
        throw new VizpexError('REFCLONE_PLAN_INVALID', 'A reviewed shot has an invalid, overlapping, duplicate, or out-of-bounds source range.');
      }
      shotIds.add(shot.shot_index!);
      previousEnd = shot.end_sec;
    }
    const keyHash = hashKey(options.idempotencyKey);
    if (plan.applied && plan.applied_idempotency_key_hash !== keyHash) {
      throw new VizpexError('PLAN_ALREADY_APPLIED', `The Phase B plan was already applied at revision ${plan.applied_revision ?? 'unknown'} (sequence ${plan.target_sequence_id ?? 'unknown'}). Continue with Phase C diff passes or start a new session.`, {
        details: { target_sequence_id: plan.target_sequence_id, applied_revision: plan.applied_revision },
      });
    }

    const graph = await options.adapter.getProjectGraph();
    const existingSequence = options.sequenceId ? graph.sequences.find((s) => s.id === options.sequenceId) : undefined;
    if (options.sequenceId && !existingSequence) throw new VizpexError('SEQUENCE_NOT_FOUND', `Target sequence "${options.sequenceId}" was not found.`);
    if (existingSequence) {
      const clipCount = existingSequence.tracks.reduce((sum, track) => sum + track.clips.length, 0);
      if (clipCount > 0 && !(plan.applied && plan.applied_idempotency_key_hash === keyHash)) {
        throw new VizpexError('TARGET_SEQUENCE_NOT_EMPTY', `Sequence "${existingSequence.id}" already contains ${clipCount} clip(s). Pass an empty sequence or omit sequence_id to create a fresh assembly sequence.`);
      }
    }

    const sequenceId = options.sequenceId ?? `seq_${session.id}`;
    const patches: EditorPatch[] = [];
    const beats = analysis.beats;

    if (!existingSequence) {
      patches.push({
        op: 'sequence.create',
        id: sequenceId,
        name: (options.name ?? `${session.name} · v2 assembly`).trim().slice(0, 80),
        width: analysis.width,
        height: analysis.height,
        fps: Math.max(1, Math.round(analysis.fps)),
      });
    }

    const shots = reviewedShots;
    const clipIdByShot = new Map<number, string>();
    for (const item of shots) {
      const shotIndex = item.shot_index ?? 0;
      const clipId = `clip_${session.id}_s${String(shotIndex).padStart(2, '0')}`;
      clipIdByShot.set(shotIndex, clipId);
      const properties: Record<string, PropertyValue> = { fit_mode: 'cover', opacity: 1 };
      patches.push({
        op: 'clip.add',
        sequence_id: sequenceId,
        clip: {
          id: clipId,
          name: `Ref shot ${String(shotIndex).padStart(2, '0')} · ${item.beat}`,
          media_path: analysis.reference_path,
          media_kind: 'video',
          start_sec: item.start_sec,
          end_sec: item.end_sec,
          source_in_sec: item.start_sec,
          source_out_sec: item.end_sec,
          enabled: true,
          properties,
        },
      });
    }

    const suggestedTransitions = options.includeSuggestedTransitions === true
      ? plan.items.filter((entry) => entry.block === 'transition').sort((a, b) => a.start_sec - b.start_sec)
      : [];
    for (const item of suggestedTransitions) {
      const shotIndex = item.shot_index ?? 0;
      const fromClip = clipIdByShot.get(shotIndex - 1);
      const toClip = clipIdByShot.get(shotIndex);
      if (!fromClip || !toClip) continue;
      const transitionType = item.reason.includes('zoomin') ? 'zoomin' : 'fade';
      patches.push({
        op: 'transition.apply',
        sequence_id: sequenceId,
        from_clip_id: fromClip,
        to_clip_id: toClip,
        type: transitionType,
        duration_sec: 0.3,
        start_sec: item.start_sec,
      });
    }

    const beatMarkers: Record<RefCloneBeat, string> = {
      hook: 'HOOK · pattern interrupt',
      body: 'BODY · value delivery',
      cta: 'CTA · follow / subscribe',
    };
    for (const range of beats) {
      patches.push({
        op: 'marker.add',
        sequence_id: sequenceId,
        marker: {
          id: `mrk_${session.id}_${range.beat}`,
          time_sec: range.start_sec,
          name: `${range.beat.toUpperCase()} · ${round(range.end_sec - range.start_sec, 1)}s`,
          comment: beatMarkers[range.beat],
          color: range.beat === 'hook' ? '#FF3D81' : range.beat === 'body' ? '#FFE45C' : '#3DDC97',
        },
      });
    }

    if (analysis.transcript.available && analysis.transcript.segments.length > 0) {
      patches.push({
        op: 'caption.replace',
        sequence_id: sequenceId,
        name: 'Reference transcript',
        language: analysis.transcript.language ?? 'en',
        cues: analysis.transcript.segments.map((seg, index) => ({
          id: `cue_${session.id}_${String(index + 1).padStart(3, '0')}`,
          start_sec: seg.start_sec,
          end_sec: seg.end_sec,
          text: seg.text,
        })),
      });
    }

    const applied = await options.adapter.applyPatch(patches, {
      expectedRevision: options.expectedRevision,
      idempotencyKey: options.idempotencyKey,
      source: options.source ?? 'vizpex.workflows.refclone.apply_plan',
    });
    let after: ProjectGraph;
    try {
      after = await options.adapter.getProjectGraph();
    } catch {
      throw new UncertainOutcomeError('Reference assembly may have been applied, but project readback failed. Inspect the editor before acknowledging recovery.', { sequence_id: sequenceId });
    }
    const target = after.sequences.find((seq) => seq.id === sequenceId);
    if (!target || after.revision !== applied.revision) {
      throw new UncertainOutcomeError('Reference assembly was dispatched, but the expected target or revision could not be verified. Inspect the editor before acknowledging recovery.', {
        sequence_id: sequenceId,
        reported_revision: applied.revision,
        readback_revision: after.revision,
      });
    }
    const observedClips = target.tracks.flatMap((track) => track.clips);
    const expectedClips = patches.filter((patch): patch is Extract<EditorPatch, { op: 'clip.add' }> => patch.op === 'clip.add');
    const clipsMatch = expectedClips.every(({ clip }) => observedClips.some((observed) =>
      observed.id === clip.id &&
      observed.media_path === clip.media_path &&
      Math.abs(observed.start_sec - clip.start_sec) < 1e-6 &&
      Math.abs(observed.end_sec - clip.end_sec) < 1e-6 &&
      Math.abs(observed.source_in_sec - (clip.source_in_sec ?? 0)) < 1e-6 &&
      Math.abs(observed.source_out_sec - (clip.source_out_sec ?? 0)) < 1e-6,
    ));
    if (!clipsMatch) {
      throw new UncertainOutcomeError('Reference assembly was dispatched, but one or more source clips or ranges did not match readback. Inspect the editor before acknowledging recovery.', { sequence_id: sequenceId });
    }
    plan.applied = true;
    plan.applied_at = this.iso();
    plan.applied_revision = applied.revision;
    plan.applied_idempotency_key_hash = keyHash;
    plan.target_sequence_id = target.id;
    session.phase = 'C';
    try {
      await this.save(session);
    } catch {
      throw new UncertainOutcomeError('Reference assembly was applied, but the workflow session could not be persisted. Inspect the editor before acknowledging recovery.', { sequence_id: sequenceId, revision: applied.revision });
    }
    return {
      session,
      sequence_id: target.id,
      patches,
      applied,
      graph: after,
      remotion_render_queue: plan.remotion_render_queue,
    };
  }

  /** Build one Phase C side-by-side diff sheet (LEFT reference, RIGHT output) at six timestamps. */
  async diffPass(sessionId: string, options: DiffPassOptions = {}): Promise<DiffPassResult> {
    const session = await this.get(sessionId);
    if (session.status === 'aborted') throw new VizpexError('REFCLONE_SESSION_ABORTED', 'Cannot run a diff pass on an aborted session.');
    const analysis = session.phase_a;
    if (!analysis) throw new VizpexError('PHASE_A_REQUIRED', 'Phase C needs the Phase A reference analysis first.');
    if (!session.phase_b?.applied) {
      throw new VizpexError('PHASE_B_REQUIRED', 'Phase C needs the applied Phase B plan (vizpex.workflows.refclone.apply_plan) before diffing.');
    }
    const passNumber = session.phase_c.passes.length + 1;
    if (passNumber > REFCLONE_REQUIRED_PASSES) {
      throw new VizpexError('DIFF_PASSES_COMPLETE', 'All three Phase C diff passes are already recorded for this session.');
    }
    const outputPath = resolve(options.outputVideo ?? session.output_video_path ?? '');
    if (!options.outputVideo && !session.output_video_path) {
      throw new VizpexError('OUTPUT_VIDEO_REQUIRED', 'Provide output_video (the rendered cut) to diff against the reference.');
    }
    if (!(await pathExists(outputPath))) throw new VizpexError('OUTPUT_VIDEO_NOT_FOUND', `Output video not found: ${outputPath}`);
    const outProbe = await this.ffmpeg.probe(outputPath);
    if (!outProbe.video) throw new VizpexError('OUTPUT_HAS_NO_VIDEO', 'The output file has no video stream to compare.');
    const commonDuration = Math.min(analysis.duration_sec, outProbe.duration_sec > 0 ? outProbe.duration_sec : analysis.duration_sec);
    if (!(commonDuration > 0.1)) throw new VizpexError('OUTPUT_TOO_SHORT', 'The output video is too short for a meaningful comparison.');

    let timestamps: number[];
    if (options.timestampsSec) {
      if (options.timestampsSec.length !== REFCLONE_DIFF_TIMESTAMPS) {
        throw new VizpexError('INVALID_TIMESTAMPS', `Exactly ${REFCLONE_DIFF_TIMESTAMPS} timestamps are required for the diff sheet (received ${options.timestampsSec.length}).`);
      }
      timestamps = options.timestampsSec.map((t, index) => {
        if (!Number.isFinite(t) || t < 0 || t > commonDuration + 1e-6) {
          throw new VizpexError('INVALID_TIMESTAMPS', `Timestamp ${index + 1} (${String(t)}s) lies outside the comparable duration [0, ${round(commonDuration, 3)}]s.`);
        }
        return round(t);
      });
      for (let i = 1; i < timestamps.length; i += 1) {
        if (timestamps[i]! <= timestamps[i - 1]!) throw new VizpexError('INVALID_TIMESTAMPS', 'Timestamps must be strictly increasing.');
      }
    } else {
      timestamps = [0.05, 0.23, 0.41, 0.59, 0.77, 0.95].map((fraction) => round(Math.min(commonDuration - 0.03, Math.max(0, commonDuration * fraction))));
    }

    const passDir = join(session.artifacts_dir, `pass_${passNumber}`);
    await mkdir(passDir, { recursive: true });
    const sheetPath = join(passDir, 'visual_diff.jpg');
    const latestPath = join(session.artifacts_dir, 'visual_diff.jpg');
    const leftLabel = 'LEFT · REFERENCE';
    const rightLabel = 'RIGHT · OUTPUT';

    // Pre-sample average colour with FFmpeg (always available; used for metrics in both paths).
    const rows: RefCloneDiffRow[] = [];
    for (const t of timestamps) {
      const [refRgb, outRgb] = await Promise.all([
        this.sampleFrameRgb(analysis.reference_path, Math.min(t, analysis.duration_sec - 0.03)),
        this.sampleFrameRgb(outputPath, Math.min(t, outProbe.duration_sec - 0.03)),
      ]);
      rows.push({ time_sec: t, ref_avg_rgb: refRgb, out_avg_rgb: outRgb, color_distance: rgbDistance(refRgb, outRgb), mean_abs_diff: null });
    }

    let renderer: RefCloneDiffPass['renderer'] = 'pillow';
    let sheetBuilt = false;
    let pythonError: string | null = null;
    const script = join(this.scriptsDir, 'make_diff_sheet.py');
    if (await pathExists(script)) {
      try {
        const result = await runProcess(
          this.pythonPath,
          [
            script,
            '--reference', analysis.reference_path,
            '--output-video', outputPath,
            '--out', sheetPath,
            '--timestamps', timestamps.join(','),
            '--left-label', leftLabel,
            '--right-label', rightLabel,
            '--ffmpeg', this.ffmpeg.ffmpegPath,
          ],
          { timeoutMs: 180_000 },
        );
        const parsed = extractJsonObject(result.stdout);
        if (parsed && parsed.ok === true && Array.isArray(parsed.rows)) {
          const scriptRows = parsed.rows as Array<Record<string, unknown>>;
          for (let i = 0; i < rows.length; i += 1) {
            const scriptRow = scriptRows[i];
            if (!scriptRow) continue;
            if (typeof scriptRow.mean_abs_diff === 'number' && Number.isFinite(scriptRow.mean_abs_diff)) rows[i]!.mean_abs_diff = round(scriptRow.mean_abs_diff, 3);
            if (Array.isArray(scriptRow.ref_avg_rgb)) rows[i]!.ref_avg_rgb = normalizeRgb(scriptRow.ref_avg_rgb);
            if (Array.isArray(scriptRow.out_avg_rgb)) rows[i]!.out_avg_rgb = normalizeRgb(scriptRow.out_avg_rgb);
            rows[i]!.color_distance = rgbDistance(rows[i]!.ref_avg_rgb, rows[i]!.out_avg_rgb);
          }
          sheetBuilt = (await pathExists(sheetPath)) && (await readFile(sheetPath)).length > 0;
        } else {
          pythonError = 'make_diff_sheet.py returned an unexpected payload.';
        }
      } catch (error) {
        pythonError = error instanceof Error ? error.message : String(error);
      }
    } else {
      pythonError = `Script not found: ${script}`;
    }

    if (!sheetBuilt) {
      renderer = 'ffmpeg-fallback';
      await this.buildFallbackDiffSheet(sheetPath, passDir, analysis.reference_path, outputPath, timestamps, rows, leftLabel, rightLabel);
    }
    await copyFile(sheetPath, latestPath);

    const diffs = rows.map((row) => row.mean_abs_diff).filter((value): value is number => typeof value === 'number');
    const pass: RefCloneDiffPass = {
      pass: passNumber,
      created_at: this.iso(),
      output_video: outputPath,
      diff_sheet_path: sheetPath,
      latest_diff_sheet_path: latestPath,
      timestamps_sec: timestamps,
      rows,
      mean_abs_diff: diffs.length > 0 ? round(diffs.reduce((a, b) => a + b, 0) / diffs.length, 3) : null,
      mean_color_distance: round(rows.reduce((sum, row) => sum + row.color_distance, 0) / rows.length, 3),
      renderer,
      ...(options.notes ? { notes: options.notes } : {}),
    };
    if (renderer === 'ffmpeg-fallback' && pythonError) {
      pass.notes = `${pass.notes ? `${pass.notes} ` : ''}(Pillow diff sheet unavailable: ${pythonError.split('\n')[0]}; used FFmpeg fallback.)`;
    }

    session.phase_c.passes.push(pass);
    session.phase_c.latest_diff_sheet = latestPath;
    session.output_video_path = outputPath;
    const completed = session.phase_c.passes.length >= REFCLONE_REQUIRED_PASSES;
    if (completed) {
      session.phase = 'complete';
      session.status = 'complete';
      session.phase_c.completed_at = this.iso();
    } else {
      session.phase = 'C';
    }
    await this.save(session);
    return {
      session,
      pass,
      passes_completed: session.phase_c.passes.length,
      passes_remaining: Math.max(0, REFCLONE_REQUIRED_PASSES - session.phase_c.passes.length),
      complete: completed,
      next: describeNextStep(session),
    };
  }

  /** Compose the 6-row side-by-side sheet with FFmpeg when Pillow is unavailable. */
  private async buildFallbackDiffSheet(
    sheetPath: string,
    passDir: string,
    referencePath: string,
    outputPath: string,
    timestamps: number[],
    rows: RefCloneDiffRow[],
    leftLabel: string,
    rightLabel: string,
  ): Promise<void> {
    const framesDir = join(passDir, 'frames');
    await mkdir(framesDir, { recursive: true });
    const cellW = 640;
    const cellH = 360;
    const leftFrames: string[] = [];
    const rightFrames: string[] = [];
    for (let i = 0; i < timestamps.length; i += 1) {
      const left = join(framesDir, `t${i + 1}_left_reference.png`);
      const right = join(framesDir, `t${i + 1}_right_output.png`);
      await this.ffmpeg.extractFrame(referencePath, left, timestamps[i]!, { width: -2, height: cellH });
      await this.ffmpeg.extractFrame(outputPath, right, timestamps[i]!, { width: -2, height: cellH });
      leftFrames.push(left);
      rightFrames.push(right);
    }
    let fontPath: string | null = null;
    for (const candidate of FONT_CANDIDATES) {
      if (await pathExists(candidate)) {
        fontPath = candidate;
        break;
      }
    }
    const inputArgs: string[] = [];
    for (let i = 0; i < timestamps.length; i += 1) {
      inputArgs.push('-i', leftFrames[i]!, '-i', rightFrames[i]!);
    }
    const filters: string[] = [];
    const layout: string[] = [];
    const t = (index: number): number => timestamps[index] ?? 0;
    for (let i = 0; i < timestamps.length; i += 1) {
      const leftInput = i * 2;
      const rightInput = i * 2 + 1;
      const fit = `scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=0x0B0B0F`;
      if (fontPath) {
        const font = filterPath(fontPath);
        filters.push(`[${leftInput}:v]${fit},drawtext=fontfile=${font}:text='${escapeDrawtext(`${leftLabel}  t=${t(i).toFixed(2)}s`)}':x=16:y=16:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=8[l${i}]`);
        filters.push(`[${rightInput}:v]${fit},drawtext=fontfile=${font}:text='${escapeDrawtext(`${rightLabel}  t=${t(i).toFixed(2)}s`)}':x=16:y=16:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=8[r${i}]`);
      } else {
        filters.push(`[${leftInput}:v]${fit}[l${i}]`);
        filters.push(`[${rightInput}:v]${fit}[r${i}]`);
      }
      layout.push(`0_${i * cellH}`);
      layout.push(`${cellW}_${i * cellH}`);
    }
    const stackInputs = timestamps.map((_, i) => `[l${i}][r${i}]`).join('');
    filters.push(`${stackInputs}xstack=inputs=${timestamps.length * 2}:layout=${layout.join('|')}:fill=0x0B0B0F[v]`);
    const args = [...inputArgs, '-filter_complex', filters.join(';'), '-map', '[v]', '-frames:v', '1', '-q:v', '2', '-update', '1', sheetPath];
    try {
      await this.ffmpeg.runRaw(args, 120_000);
    } catch (error) {
      // Last-resort: rows are still valid metrics; retry without text labels.
      if (fontPath) {
        const plainArgs = [...inputArgs, '-filter_complex', filters.map((f) => f.replace(/,drawtext=[^\[]+/, '')).join(';'), '-map', '[v]', '-frames:v', '1', '-q:v', '2', '-update', '1', sheetPath];
        await this.ffmpeg.runRaw(plainArgs, 120_000);
      } else {
        throw error;
      }
    }
    rows.forEach((row) => {
      row.mean_abs_diff = row.mean_abs_diff ?? null;
    });
  }

  async abort(sessionId: string): Promise<RefCloneSession> {
    const session = await this.get(sessionId);
    if (session.status === 'complete') throw new VizpexError('REFCLONE_SESSION_COMPLETE', 'A completed session cannot be aborted.');
    session.status = 'aborted';
    session.aborted_at = this.iso();
    await this.save(session);
    return session;
  }

  async status(sessionId: string): Promise<{ session: RefCloneSession; summary: RefCloneSessionSummary; next: { next_tool: string | null; instruction: string } }> {
    const session = await this.get(sessionId);
    return { session, summary: sessionSummary(session), next: describeNextStep(session) };
  }
}

/** Parse the last JSON object printed on a line by a helper script. */
export function extractJsonObject(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{') && line.endsWith('}'));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]!) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Keep looking.
    }
  }
  return null;
}
