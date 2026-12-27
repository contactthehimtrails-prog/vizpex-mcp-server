import { access } from 'node:fs/promises';
import type { Clip, ProjectGraph, Sequence, Track } from '../adapter/types.js';
import { getPreset, safeRectForPreset, type DeliveryPreset } from '../presets/presets.js';
import { lintCaptions, type CaptionLintReport } from '../presets/compliance.js';
import type { SubtitleCue } from '../media/captions.js';

export type AuditSeverity = 'error' | 'warning' | 'info';

export interface AuditIssue {
  severity: AuditSeverity;
  code: string;
  message: string;
  sequence_id?: string;
  track_id?: string;
  clip_id?: string;
  details?: Record<string, unknown>;
}

export interface AuditOptions {
  sequenceId?: string;
  preset?: string;
  /** Override captions; by default the caption track of the sequence is linted. */
  captions?: SubtitleCue[];
  checkMediaExists?: boolean;
  maxIssues?: number;
  /** Minimum gap on the primary video track that is reported (default 0.25s). */
  gapThresholdSec?: number;
  /** Skip caption linting entirely. */
  skipCaptions?: boolean;
}

export interface AuditReport {
  ok: boolean;
  errors: number;
  warnings: number;
  infos: number;
  preset_id: string;
  sequence_id: string | null;
  sequence_name: string | null;
  revision: number;
  duration_sec: number;
  issues: AuditIssue[];
  truncated: boolean;
  caption_lint: CaptionLintReport | null;
  checked: {
    sequences: number;
    tracks: number;
    clips: number;
    markers: number;
    transitions: number;
    caption_cues: number;
    media_paths_checked: number;
  };
  summary: string;
}

const EPS = 1e-4;

function activeSequence(graph: ProjectGraph, sequenceId?: string): Sequence | null {
  const id = sequenceId ?? graph.active_sequence_id;
  return graph.sequences.find((sequence) => sequence.id === id) ?? null;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Timecode-style rounding for human-readable audit messages. */
function sec(value: number): string {
  return `${Math.round(value * 1000) / 1000}s`;
}

/**
 * Deterministic timeline QA. Audits the whole project for structural problems
 * (duplicate ids, invalid ranges, overlaps, broken transitions, keyframe bounds)
 * and audits the selected sequence against a delivery preset (captions, safe
 * areas, gaps, missing media).
 */
export async function auditProjectGraph(graph: ProjectGraph, options: AuditOptions = {}): Promise<AuditReport> {
  const issues: AuditIssue[] = [];
  const sequence = activeSequence(graph, options.sequenceId);
  let preset: DeliveryPreset;
  let presetId: string;
  try {
    preset = getPreset(options.preset ?? 'social.reels_tiktok_shorts');
    presetId = preset.id;
  } catch {
    presetId = 'social.reels_tiktok_shorts';
    preset = getPreset(presetId);
    issues.push({
      severity: 'error',
      code: 'audit.unknown_preset',
      message: `Unknown preset "${options.preset}". Falling back to ${presetId} for the remaining checks.`,
      details: { requested_preset: options.preset },
    });
  }
  const checked = {
    sequences: graph.sequences.length,
    tracks: 0,
    clips: 0,
    markers: 0,
    transitions: 0,
    caption_cues: 0,
    media_paths_checked: 0,
  };

  // ── Project-wide structural integrity ────────────────────────────────────
  if (graph.sequences.length === 0) {
    issues.push({ severity: 'error', code: 'project.no_sequences', message: 'The project has no sequences.' });
  }
  const seenClipIds = new Map<string, string>();
  const seenSequences = new Set<string>();
  const sequenceNames = new Set<string>();
  for (const seq of graph.sequences) {
    if (seenSequences.has(seq.id)) {
      issues.push({ severity: 'error', code: 'sequence.duplicate_id', message: `Sequence id "${seq.id}" is duplicated.`, sequence_id: seq.id });
    }
    seenSequences.add(seq.id);
    if (sequenceNames.has(seq.name)) {
      issues.push({ severity: 'warning', code: 'sequence.duplicate_name', message: `Sequence name "${seq.name}" is used more than once.`, sequence_id: seq.id });
    }
    sequenceNames.add(seq.name);
    if (!Number.isFinite(seq.width) || !Number.isFinite(seq.height) || seq.width <= 0 || seq.height <= 0) {
      issues.push({ severity: 'error', code: 'sequence.invalid_dimensions', message: `Sequence "${seq.name}" has invalid dimensions.`, sequence_id: seq.id });
    }
    if (!Number.isFinite(seq.fps) || seq.fps <= 0) {
      issues.push({ severity: 'error', code: 'sequence.invalid_fps', message: `Sequence "${seq.name}" has an invalid frame rate.`, sequence_id: seq.id });
    }
    const trackIds = new Set<string>();
    for (const track of seq.tracks) {
      checked.tracks += 1;
      if (trackIds.has(track.id)) {
        issues.push({ severity: 'error', code: 'track.duplicate_id', message: `Track id "${track.id}" is duplicated in "${seq.name}".`, sequence_id: seq.id, track_id: track.id });
      }
      trackIds.add(track.id);
      for (const clip of track.clips) {
        checked.clips += 1;
        checked.media_paths_checked += clip.media_path ? 1 : 0;
        if (seenClipIds.has(clip.id)) {
          issues.push({
            severity: 'error',
            code: 'clip.duplicate_id',
            message: `Clip id "${clip.id}" is used multiple times in the project.`,
            sequence_id: seq.id,
            track_id: track.id,
            clip_id: clip.id,
          });
        }
        seenClipIds.set(clip.id, seq.id);
      }
    }
  }

  // ── Sequence-level audit ─────────────────────────────────────────────────
  let captionLint: CaptionLintReport | null = null;
  let computedDuration = 0;
  if (sequence) {
    computedDuration = 0;
    const sortedTracks = [...sequence.tracks].sort((a, b) => a.index - b.index);
    const clipById = new Map<string, { clip: Clip; track: Track }>();
    const seenIndexes = new Map<number, string>();
    for (const track of sortedTracks) {
      if (seenIndexes.has(track.index)) {
        issues.push({
          severity: 'warning',
          code: 'track.duplicate_index',
          message: `Tracks "${seenIndexes.get(track.index)}" and "${track.name}" share stack index ${track.index}.`,
          sequence_id: sequence.id,
          track_id: track.id,
        });
      }
      seenIndexes.set(track.index, track.name);
      if (track.kind === 'caption') {
        issues.push({
          severity: 'info',
          code: 'track.caption_kind_unused',
          message: `Track "${track.name}" uses the caption kind; captions live on the sequence caption track.`,
          sequence_id: sequence.id,
          track_id: track.id,
        });
        continue;
      }
      const ordered = [...track.clips].sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
      for (let i = 0; i < ordered.length; i += 1) {
        const clip = ordered[i]!;
        const base = { sequence_id: sequence.id, track_id: track.id, clip_id: clip.id };
        clipById.set(clip.id, { clip, track });
        computedDuration = Math.max(computedDuration, clip.end_sec);

        if (!Number.isFinite(clip.start_sec) || !Number.isFinite(clip.end_sec)) {
          issues.push({ severity: 'error', code: 'clip.invalid_time', message: `Clip "${clip.name}" has a non-finite start or end time.`, ...base });
          continue;
        }
        const duration = clip.end_sec - clip.start_sec;
        if (clip.start_sec < -EPS) {
          issues.push({ severity: 'error', code: 'clip.negative_start', message: `Clip "${clip.name}" starts before 0s (${sec(clip.start_sec)}).`, ...base });
        }
        if (duration <= EPS) {
          issues.push({ severity: 'error', code: 'clip.invalid_duration', message: `Clip "${clip.name}" has a non-positive duration (${sec(duration)}).`, ...base });
        } else if (duration < 1 / 24 - EPS) {
          issues.push({ severity: 'error', code: 'clip.too_short', message: `Clip "${clip.name}" is shorter than one frame at 24 fps (${sec(duration)}).`, ...base });
        }
        if (clip.source_out_sec < clip.source_in_sec - EPS) {
          issues.push({ severity: 'error', code: 'clip.invalid_source_range', message: `Clip "${clip.name}" has source_out_sec before source_in_sec.`, ...base });
        }
        if (clip.properties.speed !== undefined) {
          const speed = clip.properties.speed;
          if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
            issues.push({ severity: 'error', code: 'clip.invalid_speed', message: `Clip "${clip.name}" has an invalid speed value.`, ...base, details: { speed } });
          }
        }
        if (clip.media_kind === 'audio' && track.kind !== 'audio') {
          issues.push({ severity: 'error', code: 'clip.kind_track_mismatch', message: `Audio clip "${clip.name}" is placed on ${track.kind} track "${track.name}".`, ...base });
        }
        if (clip.media_kind !== 'audio' && track.kind === 'audio') {
          issues.push({ severity: 'error', code: 'clip.kind_track_mismatch', message: `Clip "${clip.name}" (${clip.media_kind}) is placed on audio track "${track.name}".`, ...base });
        }
        if (Array.isArray(clip.linked_clip_ids)) {
          for (const linked of clip.linked_clip_ids) {
            if (!clipById.has(linked) && !track.clips.some((c) => c.id === linked) && !sequence.tracks.some((t) => t.clips.some((c) => c.id === linked))) {
              issues.push({
                severity: 'warning',
                code: 'clip.linked_clip_missing',
                message: `Clip "${clip.name}" links to missing clip "${linked}".`,
                ...base,
                details: { linked_clip_id: linked },
              });
            }
          }
        }

        // Keyframes
        const kfKeys = new Set<string>();
        for (const kf of clip.keyframes) {
          const key = `${kf.property}@${kf.time_sec}`;
          if (kfKeys.has(key)) {
            issues.push({ severity: 'error', code: 'keyframe.duplicate', message: `Clip "${clip.name}" has duplicate keyframes for ${kf.property} at ${sec(kf.time_sec)}.`, ...base });
          }
          kfKeys.add(key);
          if (kf.time_sec < -EPS || kf.time_sec > duration + 1e-3) {
            issues.push({
              severity: 'error',
              code: 'keyframe.out_of_bounds',
              message: `Keyframe ${kf.property}@${sec(kf.time_sec)} on "${clip.name}" lies outside the clip duration (${sec(duration)}).`,
              ...base,
              details: { property: kf.property, time_sec: kf.time_sec, clip_duration_sec: Number(duration.toFixed(3)) },
            });
          }
          if (kf.interpolation === 'spring' && !kf.spring) {
            issues.push({
              severity: 'warning',
              code: 'keyframe.spring_config_missing',
              message: `Spring keyframe ${kf.property}@${sec(kf.time_sec)} on "${clip.name}" has no spring config; defaults will be used.`,
              ...base,
            });
          }
        }

        // Effects
        const effectIds = new Set<string>();
        for (const fx of clip.effects) {
          if (effectIds.has(fx.id)) {
            issues.push({ severity: 'error', code: 'effect.duplicate_id', message: `Clip "${clip.name}" has duplicate effect id "${fx.id}".`, ...base });
          }
          effectIds.add(fx.id);
        }

        // Title / graphic checks
        if (clip.media_kind === 'title' || clip.media_kind === 'graphic') {
          const text = clip.properties.text;
          if (clip.media_kind === 'title' && (typeof text !== 'string' || text.trim() === '')) {
            issues.push({ severity: 'warning', code: 'title.empty_text', message: `Title clip "${clip.name}" has no text property; set it with vizpex.clip.set_title_text.`, ...base });
          }
          const px = clip.properties.position_x;
          const py = clip.properties.position_y;
          const anchorX = typeof px === 'number' ? px : 0.5;
          const anchorY = typeof py === 'number' ? py : 0.5;
          const safe = safeRectForPreset(preset);
          const inside = anchorX >= safe.x - EPS && anchorX <= safe.x + safe.width + EPS && anchorY >= safe.y - EPS && anchorY <= safe.y + safe.height + EPS;
          if (!inside) {
            issues.push({
              severity: 'error',
              code: 'safe_area.anchor_outside',
              message: `"${clip.name}" anchor (${Math.round(anchorX * 100)}%, ${Math.round(anchorY * 100)}%) falls outside the ${preset.id} safe area (top ${preset.safe_area.top_pct}%, bottom ${preset.safe_area.bottom_pct}%, left ${preset.safe_area.left_pct}%, right ${preset.safe_area.right_pct}%).`,
              ...base,
              details: { anchor_x: anchorX, anchor_y: anchorY, preset_id: preset.id },
            });
          }
        }

        // Media existence (opt-in because it touches the filesystem per clip)
        if (options.checkMediaExists && clip.media_path) {
          const exists = await fileExists(clip.media_path);
          if (!exists) {
            issues.push({
              severity: 'error',
              code: 'media.missing',
              message: `Media file for clip "${clip.name}" was not found: ${clip.media_path}`,
              ...base,
              details: { media_path: clip.media_path },
            });
          }
        }

        // Overlap with the previous clip on the same track
        const previous = ordered[i - 1];
        if (previous && clip.start_sec < previous.end_sec - EPS) {
          const overlapSec = Math.min(previous.end_sec, clip.end_sec) - clip.start_sec;
          issues.push({
            severity: 'error',
            code: 'clip.overlap',
            message: `Clips "${previous.name}" and "${clip.name}" overlap by ${sec(overlapSec)} on track "${track.name}".`,
            ...base,
            details: { previous_clip_id: previous.id, overlap_sec: Number(overlapSec.toFixed(3)) },
          });
        }
      }

      // Gaps on the primary video track
      if (track.kind === 'video' && track === sequence.tracks.find((t) => t.kind === 'video') && ordered.length > 0) {
        const threshold = options.gapThresholdSec ?? 0.25;
        const first = ordered[0]!;
        if (first.start_sec > threshold + EPS) {
          issues.push({
            severity: 'warning',
            code: 'timeline.leading_gap',
            message: `Primary video track "${track.name}" starts with ${sec(first.start_sec)} of empty time.`,
            sequence_id: sequence.id,
            track_id: track.id,
            details: { start_sec: first.start_sec, end_sec: 0 },
          });
        }
        for (let i = 1; i < ordered.length; i += 1) {
          const gap = ordered[i]!.start_sec - ordered[i - 1]!.end_sec;
          if (gap > threshold + EPS) {
            issues.push({
              severity: 'warning',
              code: 'timeline.gap',
              message: `Gap of ${sec(gap)} on "${track.name}" between "${ordered[i - 1]!.name}" and "${ordered[i]!.name}".`,
              sequence_id: sequence.id,
              track_id: track.id,
              details: { gap_sec: Number(gap.toFixed(3)), after_clip_id: ordered[i - 1]!.id, before_clip_id: ordered[i]!.id },
            });
          }
        }
      }
    }

    // Duration consistency
    computedDuration = Number(computedDuration.toFixed(6));
    if (Math.abs((sequence.duration_sec ?? 0) - computedDuration) > 0.01) {
      issues.push({
        severity: 'error',
        code: 'sequence.duration_mismatch',
        message: `Sequence duration cache (${sec(sequence.duration_sec)}) does not match its clips (${sec(computedDuration)}).`,
        sequence_id: sequence.id,
        details: { cached_duration_sec: sequence.duration_sec, computed_duration_sec: computedDuration },
      });
    }
    if (sequence.in_point_sec !== null && sequence.out_point_sec !== null && sequence.in_point_sec >= sequence.out_point_sec) {
      issues.push({ severity: 'error', code: 'sequence.invalid_in_out', message: `Sequence "${sequence.name}" has an in-point at or after its out-point.`, sequence_id: sequence.id });
    }
    if (sequence.in_point_sec !== null && sequence.in_point_sec > computedDuration + EPS) {
      issues.push({ severity: 'error', code: 'sequence.in_point_outside', message: `Sequence "${sequence.name}" in-point lies past the end of its clips.`, sequence_id: sequence.id });
    }
    if (sequence.out_point_sec !== null && sequence.out_point_sec > computedDuration + EPS) {
      issues.push({ severity: 'error', code: 'sequence.out_point_outside', message: `Sequence "${sequence.name}" out-point lies past the end of its clips.`, sequence_id: sequence.id });
    }

    // Transitions
    const transitionIds = new Set<string>();
    const transitionPairs = new Set<string>();
    for (const transition of sequence.transitions) {
      checked.transitions += 1;
      const base = { sequence_id: sequence.id };
      if (transitionIds.has(transition.id)) {
        issues.push({ severity: 'error', code: 'transition.duplicate_id', message: `Transition id "${transition.id}" is duplicated.`, ...base });
      }
      transitionIds.add(transition.id);
      const pair = `${transition.from_clip_id}->${transition.to_clip_id}`;
      if (transitionPairs.has(pair)) {
        issues.push({ severity: 'warning', code: 'transition.duplicate_pair', message: `More than one transition joins ${pair}.`, ...base, details: { transition_id: transition.id } });
      }
      transitionPairs.add(pair);
      const from = clipById.get(transition.from_clip_id);
      const to = clipById.get(transition.to_clip_id);
      if (!from || !to) {
        issues.push({
          severity: 'error',
          code: 'transition.missing_clip',
          message: `Transition "${transition.id}" references a clip that is not in the sequence.`,
          ...base,
          details: { transition_id: transition.id, from_clip_id: transition.from_clip_id, to_clip_id: transition.to_clip_id },
        });
        continue;
      }
      if (transition.from_clip_id === transition.to_clip_id) {
        issues.push({ severity: 'error', code: 'transition.self', message: `Transition "${transition.id}" joins a clip to itself.`, ...base });
      }
      if (!(transition.duration_sec > 0)) {
        issues.push({ severity: 'error', code: 'transition.invalid_duration', message: `Transition "${transition.id}" has a non-positive duration.`, ...base });
      }
      const windowStart = Math.min(from.clip.start_sec, to.clip.start_sec);
      const windowEnd = Math.max(from.clip.end_sec, to.clip.end_sec);
      if (transition.start_sec < windowStart - EPS || transition.start_sec + Math.max(transition.duration_sec, 0) > windowEnd + EPS) {
        issues.push({
          severity: 'error',
          code: 'transition.out_of_window',
          message: `Transition "${transition.id}" (${sec(transition.start_sec)} + ${sec(transition.duration_sec)}) falls outside the two clips' window [${sec(windowStart)}, ${sec(windowEnd)}].`,
          ...base,
          details: { transition_id: transition.id },
        });
      }
    }

    // Markers
    for (const marker of sequence.markers) {
      checked.markers += 1;
      if (!Number.isFinite(marker.time_sec) || marker.time_sec < 0) {
        issues.push({ severity: 'error', code: 'marker.negative_time', message: `Marker "${marker.name}" has a negative time.`, sequence_id: sequence.id, details: { marker_id: marker.id } });
      } else if (marker.time_sec > computedDuration + 0.05 && computedDuration > 0) {
        issues.push({
          severity: 'warning',
          code: 'marker.past_end',
          message: `Marker "${marker.name}" at ${sec(marker.time_sec)} lies past the end of the sequence (${sec(computedDuration)}).`,
          sequence_id: sequence.id,
          details: { marker_id: marker.id },
        });
      }
    }

    // Empty sequence
    if (checked.clips === 0 || sequence.tracks.every((t) => t.clips.length === 0)) {
      issues.push({ severity: 'warning', code: 'sequence.empty', message: `Sequence "${sequence.name}" has no clips yet.`, sequence_id: sequence.id });
    }

    // Captions
    if (!options.skipCaptions) {
      const captionTrack = graph.caption_tracks.find((track) => track.sequence_id === sequence.id);
      const cues: SubtitleCue[] = options.captions ?? (captionTrack?.cues ?? []).map((cue) => ({ start_sec: cue.start_sec, end_sec: cue.end_sec, text: cue.text, ...(cue.speaker ? { speaker: cue.speaker } : {}), id: cue.id }));
      checked.caption_cues = cues.length;
      if (cues.length > 0) {
        captionLint = lintCaptions(cues, { preset, style: graph.caption_style });
        for (const issue of captionLint.issues) {
          issues.push({
            severity: issue.severity,
            code: issue.code,
            message: issue.message,
            sequence_id: sequence.id,
            ...(issue.cue_index !== undefined ? { details: { cue_index: issue.cue_index, ...(issue.details ?? {}) } } : issue.details ? { details: issue.details } : {}),
          });
        }
        const style = graph.caption_style;
        const safe = safeRectForPreset(preset);
        const y = typeof style.position_y_pct === 'number' ? style.position_y_pct / 100 : 0.66;
        if (y < safe.y - EPS || y > safe.y + safe.height + EPS) {
          issues.push({
            severity: 'error',
            code: 'safe_area.caption_outside',
            message: `Caption anchor at ${Math.round(y * 100)}% height falls outside the ${preset.id} safe area (${preset.safe_area.top_pct}%–${100 - preset.safe_area.bottom_pct}%).`,
            sequence_id: sequence.id,
            details: { position_y_pct: style.position_y_pct, preset_id: preset.id },
          });
        }
      }
    }
  } else {
    issues.push({
      severity: 'error',
      code: 'sequence.not_found',
      message: `Sequence "${options.sequenceId ?? graph.active_sequence_id}" was not found in the project.`,
    });
  }

  const maxIssues = Math.max(10, Math.min(500, options.maxIssues ?? 100));
  const severityRank: Record<AuditSeverity, number> = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  const truncated = issues.length > maxIssues;
  const shown = truncated ? issues.slice(0, maxIssues) : issues;
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const infos = issues.filter((i) => i.severity === 'info').length;
  return {
    ok: errors === 0,
    errors,
    warnings,
    infos,
    preset_id: presetId,
    sequence_id: sequence?.id ?? null,
    sequence_name: sequence?.name ?? null,
    revision: graph.revision,
    duration_sec: computedDuration,
    issues: shown,
    truncated,
    caption_lint: captionLint,
    checked,
    summary: `${errors} error(s), ${warnings} warning(s), ${infos} info for preset ${presetId} at revision ${graph.revision}${truncated ? ` (showing ${shown.length} of ${issues.length})` : ''}.`,
  };
}
