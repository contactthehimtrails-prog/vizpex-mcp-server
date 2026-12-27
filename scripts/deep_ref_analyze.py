#!/usr/bin/env python3
"""Deep reference-video analysis for the reference-clone-master v2 workflow.

Runs entirely locally with FFmpeg/ffprobe and the Python standard library
(numpy is used when present for faster motion math; PySceneDetect is used for
cut detection when installed, with FFmpeg scene detection as the fallback).

Measures:
  * container/video facts (duration, resolution, fps, audio presence)
  * scene cuts + shot list with per-shot average colour, brightness, motion
    score (normalised 0-100) and a cut score (visual change from prior shot)
  * colour palette (quantised histogram across sampled frames)
  * motion / pacing profile (average shot length, cuts per minute, tempo)
  * audio energy profile (RMS dB per window, dynamic range, silence ratio)
  * EBU R128 loudness (integrated LUFS, LRA, true peak)
  * optional speech transcript (--transcribe, local faster-whisper)
  * rule-based creative recommendations for cloning the reference

Usage:
  python3 scripts/deep_ref_analyze.py --input ref.mp4 --out analysis.json
      [--ffmpeg PATH] [--ffprobe PATH] [--transcribe] [--model tiny]
      [--scene-threshold 0.3] [--json]

Writes the JSON report to --out (when given) and prints it on stdout.
"""

from __future__ import annotations

import argparse
import array
import datetime
import json
import math
import os
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import (  # noqa: E402
    ScriptError,
    clamp,
    emit,
    fail,
    find_binary,
    parse_json_loose,
    rnd,
    run_command,
    write_json_file,
)

MOTION_FPS = 6
MOTION_W = 64
MOTION_H = 36
MOTION_FULL_SCALE = 40.0  # mean absolute luma delta (0-255) that maps to motion score 100
PALETTE_SIZE = 6
MIN_SHOT_SEC = 0.4
MAX_SHOTS = 16
ENERGY_MAX_POINTS = 120


# --------------------------------------------------------------------------- #
# Probing
# --------------------------------------------------------------------------- #


def parse_fraction(value: Any) -> Optional[float]:
    if not isinstance(value, str) or value in ("", "0/0", "N/A"):
        return None
    if "/" in value:
        num, _, den = value.partition("/")
        try:
            n = float(num)
            d = float(den)
        except ValueError:
            return None
        return rnd(n / d, 3) if d else None
    try:
        return rnd(float(value), 3)
    except ValueError:
        return None


def probe_input(ffprobe: str, path: str) -> Dict[str, Any]:
    code, stdout, stderr = run_command(
        [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        timeout=60.0,
    )
    if code != 0:
        raise ScriptError("FFPROBE_FAILED", f"ffprobe could not read the input: {stderr.strip()[:300]}")
    data = parse_json_loose(stdout)
    if not isinstance(data, dict):
        raise ScriptError("FFPROBE_FAILED", "ffprobe returned invalid JSON.")
    video = None
    audio = None
    for stream in data.get("streams", []) or []:
        kind = stream.get("codec_type")
        if kind == "video" and video is None:
            if (stream.get("disposition") or {}).get("attached_pic"):
                continue
            video = {
                "width": int(stream.get("width") or 0),
                "height": int(stream.get("height") or 0),
                "fps": parse_fraction(stream.get("avg_frame_rate")) or parse_fraction(stream.get("r_frame_rate")) or 0.0,
                "codec": stream.get("codec_name"),
                "duration": rnd(stream.get("duration"), 3),
            }
        elif kind == "audio" and audio is None:
            audio = {
                "channels": stream.get("channels"),
                "sample_rate": stream.get("sample_rate"),
                "codec": stream.get("codec_name"),
                "duration": rnd(stream.get("duration"), 3),
            }
    fmt = data.get("format") or {}
    duration = rnd(fmt.get("duration"), 3)
    if duration is None:
        candidates = [x.get("duration") for x in (video, audio) if isinstance(x, dict) and x.get("duration") is not None]
        duration = max(candidates) if candidates else 0.0
    return {"video": video, "audio": audio, "duration_sec": float(duration or 0.0), "format_name": fmt.get("format_name")}


def parse_loudness(stderr: str) -> Optional[Dict[str, Any]]:
    idx = stderr.rfind("Summary:")
    tail = stderr[idx:] if idx != -1 else stderr

    def grab(pattern: str) -> Optional[float]:
        match = re.search(pattern, tail)
        if not match:
            return None
        try:
            value = float(match.group(1))
        except ValueError:
            return None
        return value if math.isfinite(value) else None

    integrated = grab(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS")
    lra = grab(r"LRA:\s*(-?\d+(?:\.\d+)?)\s*LU")
    true_peak = grab(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS")
    if integrated is None and lra is None and true_peak is None:
        return None
    return {
        "input_i": rnd(integrated, 2),
        "input_lra": rnd(lra, 2),
        "input_tp": rnd(true_peak, 2),
        "input_thresh": rnd((integrated - 10.0) if integrated is not None else None, 2),
        "target_offset": rnd((-14.0 - integrated) if integrated is not None else None, 2),
        "method": "ffmpeg_ebur128",
    }


def analyze_loudness(ffmpeg: str, path: str) -> Optional[Dict[str, Any]]:
    try:
        code, _out, err = run_command(
            [ffmpeg, "-hide_banner", "-nostats", "-i", path, "-vn", "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
            timeout=120.0,
        )
    except ScriptError:
        return None
    if code != 0:
        return None
    return parse_loudness(err)


# --------------------------------------------------------------------------- #
# Scene / cut detection
# --------------------------------------------------------------------------- #


SHOWINFO_TIME_RE = re.compile(r"pts_time:([0-9]+(?:\.[0-9]+)?)")
SCENE_SCORE_RE = re.compile(r"lavfi\.scene_score=([0-9]+(?:\.[0-9]+)?)")


def detect_cuts_ffmpeg(ffmpeg: str, path: str, threshold: float) -> Tuple[List[float], List[float]]:
    """Return (cut times sorted ascending, scene scores parallel to cuts)."""
    expr = f"select='gt(scene,{threshold:.3f})',metadata=print:file=-"
    code, stdout, stderr = run_command(
        [ffmpeg, "-hide_banner", "-nostats", "-copyts", "-i", path, "-an", "-sn", "-vf", expr, "-f", "null", "-"],
        timeout=180.0,
    )
    if code != 0:
        raise ScriptError("SCENE_DETECT_FAILED", f"FFmpeg scene detection failed: {stderr.strip()[-300:]}")
    # metadata=print:file=- writes pairs of lines in order:
    #   frame:60   pts:30720   pts_time:2
    #   lavfi.scene_score=0.511093
    # (metadata lines go to stdout; diagnostics may appear on stderr).
    text = stdout + "\n" + stderr
    cuts: List[float] = []
    scores: List[float] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        time_match = SHOWINFO_TIME_RE.search(line)
        if time_match and "frame:" in line:
            t = float(time_match.group(1))
            cuts.append(round(t, 3))
            scores.append(threshold)
            continue
        score_match = SCENE_SCORE_RE.search(line)
        if score_match and cuts:
            scores[-1] = round(float(score_match.group(1)), 4)
    paired = [(c, s) for c, s in zip(cuts, scores) if c > 0.05]
    return [p[0] for p in paired], [p[1] for p in paired]


def detect_cuts_scenedetect(path: str, threshold: float) -> Optional[List[float]]:
    try:
        from scenedetect import ContentDetector, detect  # type: ignore
    except Exception:
        return None
    try:
        scenes = detect(path, ContentDetector(threshold=clamp(threshold * 100.0, 5.0, 95.0)))
    except Exception:
        return None
    cuts: List[float] = []
    for scene in scenes:
        start = scene[0]
        seconds = getattr(start, "seconds", None)
        if seconds is None:
            seconds = getattr(start, "get_seconds", lambda: None)()
        if seconds is not None and seconds > 0.05:
            cuts.append(round(float(seconds), 3))
    return sorted(set(cuts))


def detect_cuts(ffmpeg: str, path: str, threshold: float, duration: float) -> Tuple[List[float], List[float], str]:
    """Detect scene cuts, preferring PySceneDetect when installed."""
    sd_cuts = detect_cuts_scenedetect(path, threshold)
    if sd_cuts is not None:
        cuts = [c for c in sd_cuts if 0.05 < c < max(duration - 0.02, 0.1)]
        scores = [round(clamp(threshold + 0.15, 0.0, 0.99), 4) for _ in cuts]
        return cuts, scores, "scenedetect"
    cuts, scores = detect_cuts_ffmpeg(ffmpeg, path, threshold)
    fallback_scores = [round(clamp(threshold + 0.12, 0.0, 0.99), 4)] * len(cuts)
    # In case metadata scores were not captured, keep the fallback values.
    merged_scores = [s if s > 0 else fallback_scores[i] for i, s in enumerate(scores)]
    return cuts[: len(merged_scores)], merged_scores, "ffmpeg"


def build_shot_boundaries(cuts: Sequence[float], duration: float, min_shot_sec: float = MIN_SHOT_SEC, max_shots: int = MAX_SHOTS) -> List[float]:
    """Mirror of buildShotBoundaries() in src/workflows/refclone.ts."""
    dur = max(0.1, rnd(duration, 3))
    min_shot = max(0.25, min_shot_sec)
    candidates = sorted(c for c in (rnd(x, 3) for x in cuts) if min_shot < c < dur - min_shot)
    boundaries: List[float] = [0.0]
    for cut in candidates:
        if cut - boundaries[-1] >= min_shot and dur - cut >= min_shot:
            boundaries.append(cut)
    boundaries.append(dur)
    while len(boundaries) - 1 > max_shots:
        merge_at = 1
        smallest = float("inf")
        for i in range(1, len(boundaries) - 1):
            span = boundaries[i + 1] - boundaries[i - 1]
            if span < smallest:
                smallest = span
                merge_at = i
        boundaries.pop(merge_at)
    return boundaries


# --------------------------------------------------------------------------- #
# Frame sampling
# --------------------------------------------------------------------------- #


def sample_frame_rgb(ffmpeg: str, path: str, time_sec: float) -> List[int]:
    try:
        code, raw, _err = run_command(
            [ffmpeg, "-v", "error", "-nostdin", "-ss", f"{max(0.0, time_sec):.3f}", "-i", path, "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            timeout=30.0,
            binary_stdout=True,
        )
    except ScriptError:
        return [0, 0, 0]
    if code != 0 or not raw or len(raw) < 3:
        return [0, 0, 0]
    return [int(raw[0]), int(raw[1]), int(raw[2])]


def rgb_to_hex(rgb: Sequence[int]) -> str:
    return "#{:02X}{:02X}{:02X}".format(int(clamp(rgb[0], 0, 255)), int(clamp(rgb[1], 0, 255)), int(clamp(rgb[2], 0, 255)))


def sample_small_frames(ffmpeg: str, path: str, time_sec: float, size: int = 32) -> Optional[bytes]:
    try:
        code, raw, _err = run_command(
            [ffmpeg, "-v", "error", "-nostdin", "-ss", f"{max(0.0, time_sec):.3f}", "-i", path, "-frames:v", "1", "-vf", f"scale={size}:{size}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            timeout=30.0,
            binary_stdout=True,
        )
    except ScriptError:
        return None
    if code != 0 or not raw or len(raw) < size * size * 3:
        return None
    return bytes(raw[: size * size * 3])


def compute_palette(ffmpeg: str, path: str, duration: float, samples: int = 8, size: int = 32) -> Dict[str, Any]:
    buckets: Dict[Tuple[int, int, int], List[float]] = {}
    total = 0
    pixels_all = size * size * samples
    for i in range(samples):
        t = ((i + 0.5) / samples) * max(duration, 0.1)
        raw = sample_small_frames(ffmpeg, path, min(t, max(0.0, duration - 0.05)), size)
        if raw is None:
            continue
        frame_pixels = len(raw) // 3
        total += frame_pixels
        for px in range(frame_pixels):
            r, g, b = raw[px * 3], raw[px * 3 + 1], raw[px * 3 + 2]
            key = (r >> 4, g >> 4, b >> 4)
            acc = buckets.get(key)
            if acc is None:
                buckets[key] = [1.0, float(r), float(g), float(b)]
            else:
                acc[0] += 1.0
                acc[1] += r
                acc[2] += g
                acc[3] += b
    if total == 0 or not buckets:
        return {"palette": [], "mean_rgb": [0, 0, 0], "mean_hex": "#000000"}
    mean_r = sum(v[1] for v in buckets.values()) / total
    mean_g = sum(v[2] for v in buckets.values()) / total
    mean_b = sum(v[3] for v in buckets.values()) / total
    top = sorted(buckets.values(), key=lambda v: v[0], reverse=True)[:PALETTE_SIZE]
    palette = []
    for count, sr, sg, sb in top:
        rgb = [int(round(sr / count)), int(round(sg / count)), int(round(sb / count))]
        palette.append({"hex": rgb_to_hex(rgb), "rgb": rgb, "share": round(count / total, 4)})
    return {
        "palette": palette,
        "mean_rgb": [int(round(mean_r)), int(round(mean_g)), int(round(mean_b))],
        "mean_hex": rgb_to_hex([mean_r, mean_g, mean_b]),
        "samples": samples,
        "pixels_sampled": total,
    }


def compute_motion(ffmpeg: str, path: str, duration: float) -> List[Tuple[float, float]]:
    """Return [(midpoint_sec, mean_abs_luma_diff)] sampled at MOTION_FPS."""
    try:
        code, raw, _err = run_command(
            [
                ffmpeg, "-v", "error", "-nostdin", "-i", path, "-an",
                "-vf", f"fps={MOTION_FPS},scale={MOTION_W}:{MOTION_H}:flags=area,format=gray",
                "-f", "rawvideo", "-pix_fmt", "gray", "-",
            ],
            timeout=min(240.0, 30.0 + duration),
            binary_stdout=True,
        )
    except ScriptError:
        return []
    frame_size = MOTION_W * MOTION_H
    if code != 0 or not raw or len(raw) < frame_size * 2:
        return []
    frame_count = len(raw) // frame_size
    memset = bytes(frame_size)
    frames = [raw[i * frame_size : (i + 1) * frame_size] for i in range(frame_count)]
    del memset
    diffs: List[Tuple[float, float]] = []
    try:
        import numpy as np  # type: ignore

        arr = np.frombuffer(raw[: frame_count * frame_size], dtype=np.uint8).reshape(frame_count, frame_size).astype(np.int16)
        delta = np.abs(np.diff(arr, axis=0)).mean(axis=1)
        for i in range(frame_count - 1):
            mid = (i + 0.5) / MOTION_FPS
            diffs.append((mid, float(delta[i])))
    except Exception:
        prev = frames[0]
        for i in range(1, frame_count):
            cur = frames[i]
            total = sum(abs(a - b) for a, b in zip(prev, cur))
            diffs.append(((i - 0.5) / MOTION_FPS, total / frame_size))
            prev = cur
    return diffs


# --------------------------------------------------------------------------- #
# Audio energy profile
# --------------------------------------------------------------------------- #


def compute_energy_profile(ffmpeg: str, path: str, duration: float) -> Dict[str, Any]:
    raw_rate = 8000
    try:
        code, raw, _err = run_command(
            [ffmpeg, "-v", "error", "-nostdin", "-i", path, "-vn", "-ac", "1", "-ar", str(raw_rate), "-f", "s16le", "-acodec", "pcm_s16le", "-"],
            timeout=min(240.0, 30.0 + duration),
            binary_stdout=True,
        )
    except ScriptError as exc:
        return {"available": False, "method": "rms_windows", "error": exc.message, "points": []}
    if code != 0 or not raw or len(raw) < 2:
        return {"available": False, "method": "rms_windows", "error": "no decodable audio samples", "points": []}
    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    if sys.byteorder == "big":
        samples.byteswap()
    total_sec = len(samples) / float(raw_rate)
    if total_sec <= 0:
        return {"available": False, "method": "rms_windows", "error": "empty audio", "points": []}
    window_sec = max(0.25, round(total_sec / ENERGY_MAX_POINTS, 2)) if total_sec / 0.25 > ENERGY_MAX_POINTS else 0.25
    window_samples = max(1, int(round(window_sec * raw_rate)))
    points: List[Dict[str, Any]] = []
    rms_values: List[float] = []
    for start in range(0, len(samples), window_samples):
        chunk = samples[start : start + window_samples]
        if not chunk:
            continue
        energy = 0.0
        for value in chunk:
            energy += float(value) * float(value)
        rms = math.sqrt(energy / len(chunk))
        db = 20.0 * math.log10(rms / 32768.0) if rms > 0 else -90.0
        db = clamp(db, -90.0, 0.0)
        rms_values.append(db)
        points.append({"start_sec": round(start / float(raw_rate), 3), "rms_db": round(db, 2)})
    if not rms_values:
        return {"available": False, "method": "rms_windows", "error": "no windows", "points": []}
    mean_db = sum(rms_values) / len(rms_values)
    peak_db = max(rms_values)
    min_db = min(rms_values)
    for point in points:
        if point["rms_db"] <= -55.0:
            point["level"] = "silent"
        elif point["rms_db"] < mean_db - 4.0:
            point["level"] = "quiet"
        elif point["rms_db"] > mean_db + 4.0:
            point["level"] = "loud"
        else:
            point["level"] = "mid"
    silent_windows = sum(1 for value in rms_values if value <= -45.0)
    loud_windows = sum(1 for value in rms_values if value >= mean_db + 3.0)
    onset = next((p["start_sec"] for p in points if p["rms_db"] > -45.0), None)
    return {
        "available": True,
        "method": "rms_windows",
        "window_sec": window_sec,
        "sample_rate": raw_rate,
        "mean_rms_db": round(mean_db, 2),
        "peak_rms_db": round(peak_db, 2),
        "min_rms_db": round(min_db, 2),
        "dynamic_range_db": round(peak_db - min_db, 2),
        "silence_ratio": round(silent_windows / len(rms_values), 3),
        "loud_window_ratio": round(loud_windows / len(rms_values), 3),
        "first_audible_sec": onset,
        "points": points,
    }


# --------------------------------------------------------------------------- #
# Recommendations
# --------------------------------------------------------------------------- #


def build_recommendations(
    *,
    duration: float,
    pacing: Dict[str, Any],
    motion: Dict[str, Any],
    palette_block: Dict[str, Any],
    loudness: Optional[Dict[str, Any]],
    energy: Dict[str, Any],
    transcript: Dict[str, Any],
    shots: List[Dict[str, Any]],
) -> List[str]:
    recs: List[str] = []
    avg = pacing["avg_shot_sec"]
    if pacing["cut_count"] == 0:
        recs.append(f"No scene cuts detected in {duration:.1f}s: the reference is a single continuous take. Reproduce it with camera push-ins/parallax and graphic overlays rather than hard cuts.")
    elif pacing["tempo"] == "fast":
        recs.append(f"Fast pacing: {pacing['cut_count']} cuts, average shot {avg:.2f}s ({pacing['cuts_per_minute']:.0f} cuts/min). Keep the hook to 1-3 quick shots inside the first 3s and route titles/CTAs to Remotion for kinetic motion.")
    elif pacing["tempo"] == "medium":
        recs.append(f"Medium pacing: {pacing['cut_count']} cuts, average shot {avg:.2f}s. Match each beat with one visual change (cut, punch-in or overlay) every {avg:.1f}-{avg * 1.5:.1f}s.")
    else:
        recs.append(f"Slow, cinematic pacing: {pacing['cut_count']} cuts, average shot {avg:.2f}s. Use gradual push-ins (SpringCameraRig) and layered b-roll instead of rapid cuts.")

    early_cuts = [s for s in pacing.get("shot_starts_sec", []) if 0.05 < s <= min(3.0, duration)]
    if duration >= 6.0:
        if len(early_cuts) == 0:
            recs.append("Hook window (first 3s) has no cut: add a pattern interrupt before 2.5s (whip transition, speed ramp, zoom punch or a bold text card) to match short-form retention patterns.")
        else:
            recs.append(f"Hook window has {len(early_cuts)} cut(s) in the first 3s: mirror that rhythm in the opening and place the main promise as a 1-3 word-per-line headline inside the safe area.")

    if motion["mean_motion_score"] >= 45:
        recs.append(f"High on-screen motion (mean {motion['mean_motion_score']:.0f}/100, peak {motion['max_motion_score']:.0f}/100): stabilise text legibility with a solid stroke/shadow, short 1-3 word captions and higher-energy SFX whooshes at cuts.")
    elif motion["mean_motion_score"] <= 15:
        recs.append(f"Low on-screen motion (mean {motion['mean_motion_score']:.0f}/100): energy comes from edits, captions and sound. Add camera push-ins, parallax layers or subtle scale keyframes so static shots still feel alive.")

    mean_rgb = palette_block.get("mean_rgb", [0, 0, 0])
    palette_hex = ", ".join(p["hex"] for p in palette_block.get("palette", [])[:4])
    warmth = "warm" if mean_rgb[0] > mean_rgb[2] + 8 else "cool" if mean_rgb[2] > mean_rgb[0] + 8 else "neutral"
    recs.append(f"Palette is {warmth} (mean {palette_block.get('mean_hex', '#000000')}; dominant {palette_hex}). Match source clips with scripts/match_color.py before building titles, and reuse these accents in captions/CTA colours.")

    if loudness and loudness.get("input_i") is not None:
        integrated = float(loudness["input_i"])
        lra = loudness.get("input_lra")
        if integrated < -22.0:
            recs.append(f"Reference loudness is quiet ({integrated:.1f} LUFS integrated, LRA {lra if lra is not None else 'n/a'} LU): target about +{-14.0 - integrated:.1f} dB lift during mixing, then normalize to the delivery preset with vizpex.audio.normalize_loudness.")
        elif integrated > -12.0:
            recs.append(f"Reference loudness is hot ({integrated:.1f} LUFS integrated): dial dialogue/music beds back before the preset loudness pass so peaks stay under the true-peak ceiling.")
        else:
            recs.append(f"Reference loudness sits at {integrated:.1f} LUFS integrated (LRA {lra if lra is not None else 'n/a'} LU, true peak {loudness.get('input_tp')} dBFS): recreate the dynamics with a dense music bed and keep the preset loudness target authoritative.")
    elif energy.get("available"):
        recs.append(f"No EBU R128 loudness summary, but RMS energy averages {energy['mean_rms_db']:.1f} dB with a {energy['dynamic_range_db']:.1f} dB dynamic range and {round(energy['silence_ratio'] * 100)}% near-silence.")
    else:
        recs.append("No measurable audio track: plan music/SFX beds or route a silent hero cut to Remotion for kinetic text-driven storytelling.")

    if energy.get("available"):
        silence = energy["silence_ratio"]
        if silence >= 0.35:
            recs.append(f"{round(silence * 100)}% of the reference runs near silence: treat pauses as deliberate beats (tension before the reveal / CTA) and place transitions immediately after them.")
        if energy.get("first_audible_sec") is not None and energy["first_audible_sec"] <= 0.5:
            recs.append("Audio begins almost immediately: open with an audible SFX hit or first syllable in the first 0.5s instead of a slow fade-in.")

    if transcript.get("available"):
        segments = transcript.get("segments") or []
        text = " ".join(str(s.get("text", "")) for s in segments).strip()
        words = len(text.split())
        wpm = (words / duration * 60.0) if duration > 0 else 0.0
        first_line = next((str(s.get("text", "")).strip() for s in segments if str(s.get("text", "")).strip()), "")
        recs.append(f"Transcript: {words} words in {duration:.1f}s (~{wpm:.0f} WPM, language {transcript.get('language') or 'unknown'}). Match speaking rate; hook line: \"{first_line[:90]}\".")
        if wpm > 185:
            recs.append("Speech is faster than ~180 WPM: lead captions must stay at 1-3 words per line and never obscure the subject's face or hands.")
    elif transcript.get("error"):
        recs.append(f"Transcription was requested but unavailable ({transcript['error']}); rely on visual pacing and add speech cues manually if needed.")
    else:
        recs.append("Transcript not requested (Phase A is cheap by default). Re-run vizpex.workflows.refclone.analyze with transcribe=true when spoken-word timing matters.")

    strong_cuts = sum(1 for s in shots if (s.get("cut_score") or 0) >= 0.5)
    if strong_cuts:
        recs.append(f"{strong_cuts} shot change(s) carry a strong visual cut score (>= 0.5): mirror them with full-frame transitions (whip pan, zoom punch, flash) and an SFX hit aligned on the cut frame.")
    return recs


# --------------------------------------------------------------------------- #
# Main analysis
# --------------------------------------------------------------------------- #


def analyze(
    input_path: str,
    ffmpeg: str,
    ffprobe: str,
    scene_threshold: float = 0.3,
    transcribe: bool = False,
    model: Optional[str] = None,
) -> Dict[str, Any]:
    started = time.time()
    if not os.path.isfile(input_path):
        raise ScriptError("INPUT_NOT_FOUND", f"Input video not found: {input_path}")
    probe = probe_input(ffprobe, input_path)
    video = probe["video"]
    if video is None:
        raise ScriptError("NO_VIDEO_STREAM", "The input has no video stream; deep reference analysis needs a video.")
    duration = float(probe["duration_sec"] or video.get("duration") or 0.0)
    if duration <= 0.05:
        raise ScriptError("INVALID_INPUT", "The input video has no measurable duration.")
    width = int(video["width"])
    height = int(video["height"])
    fps = float(video["fps"] or 0.0)
    has_audio = probe["audio"] is not None

    cuts, cut_scores, cut_method = detect_cuts(ffmpeg, input_path, scene_threshold, duration)
    boundaries = build_shot_boundaries(cuts, duration)
    motion_samples = compute_motion(ffmpeg, input_path, duration)
    palette_block = compute_palette(ffmpeg, input_path, duration)

    # Aggregate motion per shot from samples whose midpoint falls inside the shot.
    shot_motion_scores: List[Optional[float]] = []
    overall_deltas = [d for _t, d in motion_samples]
    for i in range(len(boundaries) - 1):
        start, end = boundaries[i], boundaries[i + 1]
        inside = [d for t, d in motion_samples if start <= t < end]
        if inside:
            mean_delta = sum(inside) / len(inside)
            shot_motion_scores.append(round(clamp(mean_delta / MOTION_FULL_SCALE * 100.0, 0.0, 100.0), 1))
        else:
            shot_motion_scores.append(None)

    cut_score_by_time = {round(c, 2): s for c, s in zip(cuts, cut_scores)}
    shots: List[Dict[str, Any]] = []
    prev_rgb: Optional[List[int]] = None
    for i in range(len(boundaries) - 1):
        start, end = boundaries[i], boundaries[i + 1]
        mid = min(duration - 0.05, round((start + end) / 2.0, 3))
        rgb = sample_frame_rgb(ffmpeg, input_path, max(0.0, mid))
        brightness = round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]), 1)
        if i == 0:
            cut_score = 0.0
        else:
            # Prefer the detector's scene score for the cut nearest this boundary; otherwise use colour distance.
            nearest = min(cut_score_by_time.items(), key=lambda kv: abs(kv[0] - start), default=None)
            color_dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(rgb, prev_rgb or [0, 0, 0]))) / 441.673
            cut_score = round(clamp(nearest[1] if nearest and abs(nearest[0] - start) <= 0.2 else color_dist, 0.0, 1.0), 3)
        shots.append(
            {
                "index": i + 1,
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "duration_sec": round(end - start, 3),
                "avg_rgb": rgb,
                "hex": rgb_to_hex(rgb),
                "brightness": brightness,
                "motion_score": shot_motion_scores[i],
                "cut_score": cut_score,
            }
        )
        prev_rgb = rgb

    # Pacing profile.
    durations = [s["duration_sec"] for s in shots]
    avg_shot = statistics.mean(durations) if durations else duration
    median_shot = statistics.median(durations) if durations else duration
    cuts_per_minute = (len(cuts) / duration * 60.0) if duration > 0 else 0.0
    tempo = "fast" if avg_shot < 1.6 else "medium" if avg_shot < 3.6 else "slow"
    pacing = {
        "cut_count": len(cuts),
        "shot_count": len(shots),
        "avg_shot_sec": round(avg_shot, 3),
        "median_shot_sec": round(median_shot, 3),
        "fastest_shot_sec": round(min(durations), 3) if durations else round(duration, 3),
        "slowest_shot_sec": round(max(durations), 3) if durations else round(duration, 3),
        "cuts_per_minute": round(cuts_per_minute, 2),
        "tempo": tempo,
        "hook_cuts_first_3s": len([c for c in cuts if 0.05 < c <= min(3.0, duration)]),
        "shot_starts_sec": [round(s["start_sec"], 3) for s in shots],
    }

    scored = [s["motion_score"] for s in shots if s["motion_score"] is not None]
    overall_mean_motion = round(clamp((sum(overall_deltas) / len(overall_deltas)) / MOTION_FULL_SCALE * 100.0, 0.0, 100.0), 1) if overall_deltas else 0.0
    overall_peak_motion = round(clamp(max(overall_deltas) / MOTION_FULL_SCALE * 100.0, 0.0, 100.0), 1) if overall_deltas else 0.0
    motion = {
        "method": "frame_difference_luma",
        "sample_fps": MOTION_FPS,
        "sample_resolution": [MOTION_W, MOTION_H],
        "mean_motion_score": overall_mean_motion,
        "peak_motion_score": overall_peak_motion,
        "mean_shot_motion_score": round(sum(scored) / len(scored), 1) if scored else None,
        "max_shot_motion_score": max(scored) if scored else None,
        "scale": "0-100 (100 = mean absolute luma delta of 40/255 between 6 fps samples)",
    }

    loudness = analyze_loudness(ffmpeg, input_path) if has_audio else None
    energy = compute_energy_profile(ffmpeg, input_path, duration) if has_audio else {"available": False, "method": "rms_windows", "error": "no audio stream", "points": []}

    transcript: Dict[str, Any]
    if transcribe:
        if not has_audio:
            transcript = {"available": False, "source": "faster-whisper", "error": "The reference has no audio stream to transcribe.", "segments": []}
        else:
            from transcribe_media import load_transcript_for_deep_analysis

            transcript = load_transcript_for_deep_analysis(
                input_path,
                model_name=model or os.environ.get("VIZPEX_WHISPER_MODEL", "base"),
                ffmpeg_path=ffmpeg,
            )
    else:
        transcript = {"available": False, "source": "faster-whisper", "skipped": True, "segments": []}

    recommendations = build_recommendations(
        duration=duration,
        pacing=pacing,
        motion=motion,
        palette_block=palette_block,
        loudness=loudness,
        energy=energy,
        transcript=transcript,
        shots=shots,
    )

    return {
        "ok": True,
        "script": "deep_ref_analyze.py",
        "input": os.path.abspath(input_path),
        "generated_at": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "duration_sec": round(duration, 3),
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "orientation": "square" if width == height else "portrait" if height > width else "landscape",
        "has_audio": has_audio,
        "video_codec": video.get("codec"),
        "audio_codec": (probe["audio"] or {}).get("codec"),
        "cuts": [{"time_sec": round(c, 3), "scene_score": round(s, 4)} for c, s in zip(cuts, cut_scores)],
        "scene_cuts_sec": [round(c, 3) for c in cuts],
        "cut_detection": {"method": cut_method, "threshold": scene_threshold},
        "shots": shots,
        "pacing": pacing,
        "motion": motion,
        "palette": palette_block["palette"],
        "palette_mean_rgb": palette_block["mean_rgb"],
        "palette_mean_hex": palette_block["mean_hex"],
        "loudness": loudness,
        "energy_profile": energy,
        "transcript": transcript,
        "recommendations": recommendations,
        "duration_ms": int((time.time() - started) * 1000),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Deep local analysis of a reference video (shots, cuts, palette, motion, energy, loudness, optional transcript).")
    parser.add_argument("--input", required=True, help="Reference video path.")
    parser.add_argument("--out", default=None, help="Write the JSON analysis to this path.")
    parser.add_argument("--ffmpeg", default=None, help="FFmpeg executable path.")
    parser.add_argument("--ffprobe", default=None, help="ffprobe executable path.")
    parser.add_argument("--transcribe", action="store_true", help="Also transcribe speech with local faster-whisper (opt-in).")
    parser.add_argument("--model", default=None, help="faster-whisper model name for --transcribe (default VIZPEX_WHISPER_MODEL or base).")
    parser.add_argument("--scene-threshold", type=float, default=0.3, dest="scene_threshold", help="Scene cut threshold 0.01-0.99 (default 0.3).")
    parser.add_argument("--json", action="store_true", help="JSON is always printed; accepted for consistency.")
    args = parser.parse_args()

    try:
        ffmpeg = find_binary(args.ffmpeg, "VIZPEX_FFMPEG", ["ffmpeg"])
        ffprobe = find_binary(args.ffprobe, "VIZPEX_FFPROBE", ["ffprobe"])
        if not ffmpeg:
            raise ScriptError("FFMPEG_NOT_FOUND", "FFmpeg was not found. Install it or set VIZPEX_FFMPEG.")
        if not ffprobe:
            raise ScriptError("FFPROBE_NOT_FOUND", "ffprobe was not found. Install FFmpeg or set VIZPEX_FFPROBE.")
        report = analyze(
            input_path=args.input,
            ffmpeg=ffmpeg,
            ffprobe=ffprobe,
            scene_threshold=clamp(args.scene_threshold, 0.01, 0.99),
            transcribe=args.transcribe,
            model=args.model,
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
        return  # unreachable

    if args.out:
        try:
            write_json_file(args.out, report)
        except OSError as exc:
            fail("OUTPUT_WRITE_FAILED", f"Could not write analysis JSON to {args.out}: {exc}")
    emit(report, 0)


if __name__ == "__main__":
    main()
