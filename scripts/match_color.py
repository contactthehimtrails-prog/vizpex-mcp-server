#!/usr/bin/env python3
"""Local colour-match helper: compute grading offsets for a clip frame vs a reference.

Compares luminance, contrast, white balance, saturation and tonal
highlights/shadows between an input frame (image or video) and a reference
frame (image or video), then reports suggested values for the editor's colour
tools:

  exposure     stops            (-2.0 .. 2.0)    vizpex.clip.set_exposure
  contrast     multiplier       (0.5 .. 2.0)     vizpex.clip.set_contrast
  saturation   multiplier       (0.4 .. 2.0)     vizpex.clip.set_saturation
  temperature  percent          (-100 .. 100)    vizpex.clip.set_temperature
  tint         percent          (-100 .. 100)    vizpex.clip.set_tint
  hints.highlights / hints.shadows (normalised -1 .. 1)

Optionally renders an approximate graded preview (Pillow LUT pipeline) so the
match can be reviewed before touching the timeline. No paid APIs, no uploads.

Usage:
  python3 scripts/match_color.py --input clip_frame.jpg --reference ref_frame.jpg
      --output graded_preview.jpg [--strength 1.0] [--time 0] [--reference-time 0]
      [--ffmpeg PATH] [--ffprobe PATH] [--max-preview-width 1280] [--json]

Requires Pillow (pip install Pillow).
"""

from __future__ import annotations

import argparse
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import ScriptError, clamp, emit, fail, rnd  # noqa: E402

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif", ".ppm"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".ts", ".mts", ".mxf", ".flv", ".wmv"}

EXPOSURE_RANGE = (-2.0, 2.0)
CONTRAST_RANGE = (0.5, 2.0)
SATURATION_RANGE = (0.4, 2.0)
TEMP_RANGE = (-100.0, 100.0)
TINT_RANGE = (-100.0, 100.0)


def _load_pillow() -> Tuple[Any, Any, Any, str]:
    try:
        import PIL  # type: ignore
        from PIL import Image, ImageEnhance, ImageStat  # type: ignore

        return Image, ImageEnhance, ImageStat, str(getattr(PIL, "__version__", "unknown"))
    except Exception as exc:
        raise ScriptError(
            "DEPENDENCY_MISSING",
            "Pillow is required for colour matching. Install it with: pip install Pillow",
            {"missing": "PIL", "import_error": str(exc)},
        )


def _probe_duration(ffprobe: Optional[str], path: str) -> Optional[float]:
    if not ffprobe:
        return None
    import subprocess

    try:
        proc = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, shell=False, check=False,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    try:
        value = float(proc.stdout.decode("utf-8", "replace").strip())
    except ValueError:
        return None
    return value if math.isfinite(value) and value > 0 else None


def load_frame(path: str, time_sec: float, ffmpeg: Optional[str], ffprobe: Optional[str], label: str) -> Any:
    """Load an image frame from a still or a video (via FFmpeg) as PIL RGB."""
    Image, _ImageEnhance, _ImageStat, _version = _load_pillow()
    if not os.path.isfile(path):
        raise ScriptError(f"{label.upper()}_NOT_FOUND", f"{label.capitalize()} file not found: {path}")
    ext = os.path.splitext(path)[1].lower()
    if ext in IMAGE_EXTENSIONS:
        try:
            with Image.open(path) as img:
                return img.convert("RGB")
        except Exception as exc:
            raise ScriptError(f"{label.upper()}_UNREADABLE", f"Could not read {label} image {path}: {exc}")
    # Video (or unknown extension treated as video): extract with FFmpeg.
    if not ffmpeg:
        import shutil

        ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise ScriptError("FFMPEG_NOT_FOUND", "FFmpeg is required to sample a frame from a video input. Install FFmpeg or pass an image frame.")
    duration = _probe_duration(ffprobe, path)
    t = max(0.0, float(time_sec))
    if duration is not None and duration > 0.1:
        t = min(t, max(0.0, duration - 0.05))
    import subprocess

    cmd = [ffmpeg, "-v", "error", "-nostdin", "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1", "-vf", "scale=iw:ih", "-f", "image2pipe", "-vcodec", "png", "-"]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, shell=False, check=False)
    except Exception as exc:
        raise ScriptError("FRAME_EXTRACT_FAILED", f"Could not extract a frame from {label} video: {exc}")
    if proc.returncode != 0 or not proc.stdout:
        detail = proc.stderr.decode("utf-8", "replace").strip()[:200]
        raise ScriptError("FRAME_EXTRACT_FAILED", f"FFmpeg could not extract a frame at {t:.2f}s from the {label} video: {detail}")
    import io

    try:
        with Image.open(io.BytesIO(proc.stdout)) as img:
            return img.convert("RGB")
    except Exception as exc:
        raise ScriptError("FRAME_EXTRACT_FAILED", f"Extracted {label} frame was not a readable image: {exc}")


def image_stats(img: Any, ImageStat: Any, max_side: int = 320) -> Dict[str, Any]:
    """Downsample and compute mean/std RGB, luma, saturation and tonal percentiles."""
    work = img.copy()
    work.thumbnail((max_side, max_side))
    rgb = work.convert("RGB")
    stat = ImageStat.Stat(rgb)
    mean = [float(v) for v in stat.mean[:3]]
    std = [float(v) for v in stat.stddev[:3]]
    luma_img = rgb.convert("L")
    luma_stat = ImageStat.Stat(luma_img)
    luma_mean = float(luma_stat.mean[0])
    luma_std = float(luma_stat.stddev[0])
    saturation_mean = float(ImageStat.Stat(rgb.convert("HSV")).mean[1])
    hist = luma_img.histogram()
    total = sum(hist) or 1

    def percentile(p: float) -> float:
        target = p * total
        acc = 0
        for value, count in enumerate(hist):
            acc += count
            if acc >= target:
                return float(value)
        return 255.0

    return {
        "width": img.width,
        "height": img.height,
        "mean_rgb": mean,
        "std_rgb": std,
        "luma_mean": luma_mean,
        "luma_std": luma_std,
        "luma_p10": percentile(0.10),
        "luma_p50": percentile(0.50),
        "luma_p90": percentile(0.90),
        "saturation_mean": saturation_mean,
        "luma_min": float(next((i for i, c in enumerate(hist) if c > 0), 0)),
        "luma_max": float(next((i for i in range(255, -1, -1) if hist[i] > 0), 255)),
    }


def _round(value: float, digits: int = 2) -> float:
    return round(float(value), digits)


def compute_grading(input_stats: Dict[str, Any], ref_stats: Dict[str, Any], strength: float = 1.0) -> Dict[str, Any]:
    """Compute suggested grading values and preview pipeline parameters."""
    strength = clamp(strength, 0.0, 1.0)
    clamps: List[str] = []

    in_mean = input_stats["mean_rgb"]
    ref_mean = ref_stats["mean_rgb"]
    in_luma = input_stats["luma_mean"]
    ref_luma = ref_stats["luma_mean"]

    # 1. Exposure: luminance gain expressed in stops (soft floor avoids blowing up dark frames).
    luma_gain = clamp((ref_luma + 8.0) / (in_luma + 8.0), 0.25, 4.0)
    raw_ev = math.log2(luma_gain)
    ev = raw_ev * strength
    if ev < EXPOSURE_RANGE[0] or ev > EXPOSURE_RANGE[1]:
        clamps.append(f"exposure clamped to {EXPOSURE_RANGE} (raw {raw_ev:.2f} stops)")
        ev = clamp(ev, *EXPOSURE_RANGE)
    ev = _round(ev / 0.05) * 0.05
    ev = _round(clamp(ev, *EXPOSURE_RANGE), 2)
    applied_gain = 2.0 ** ev

    # 2. Contrast: ratio of luma spread; conservative limits keep the preview natural.
    raw_contrast = (ref_stats["luma_std"] + 2.0) / (input_stats["luma_std"] + 2.0)
    contrast_unclamped = raw_contrast * strength + (1.0 - strength)
    contrast = clamp(contrast_unclamped, *CONTRAST_RANGE)
    if abs(contrast - contrast_unclamped) > 1e-6:
        clamps.append(f"contrast clamped to {CONTRAST_RANGE} (raw {raw_contrast:.2f})")
    contrast = _round(contrast, 2)

    # 3. White balance after exposure: red/blue ratio drives temperature, green vs magenta drives tint.
    after_mean = [max(1.0, c * applied_gain) for c in in_mean]
    ratios = [ref_mean[i] / after_mean[i] for i in range(3)]
    raw_temp = clamp((ratios[0] - ratios[2]) * 55.0, -400.0, 400.0)
    raw_tint = clamp(((ratios[0] + ratios[2]) / 2.0 - ratios[1]) * 55.0, -400.0, 400.0)
    temperature = raw_temp * strength
    tint = raw_tint * strength
    if abs(temperature) > 100.0:
        clamps.append(f"temperature clamped to {TEMP_RANGE} (raw {raw_temp:.0f}%)")
    if abs(tint) > 100.0:
        clamps.append(f"tint clamped to {TINT_RANGE} (raw {raw_tint:.0f}%)")
    temperature = int(round(clamp(temperature, *TEMP_RANGE)))
    tint = int(round(clamp(tint, *TINT_RANGE)))

    # 4. Saturation multiplier from HSV saturation means.
    raw_sat = (ref_stats["saturation_mean"] + 4.0) / (input_stats["saturation_mean"] + 4.0)
    sat_unclamped = raw_sat * strength + (1.0 - strength)
    saturation = clamp(sat_unclamped, *SATURATION_RANGE)
    if abs(saturation - sat_unclamped) > 1e-6:
        clamps.append(f"saturation clamped to {SATURATION_RANGE} (raw {raw_sat:.2f})")
    saturation = _round(saturation, 2)

    # 5. Hints: highlight / shadow offsets after exposure gain (normalised -1..1).
    ref_hi, in_hi = ref_stats["luma_p90"], clamp(input_stats["luma_p90"] * applied_gain, 0.0, 255.0)
    ref_lo, in_lo = ref_stats["luma_p10"], clamp(input_stats["luma_p10"] * applied_gain, 0.0, 255.0)
    highlights_hint = _round(clamp((ref_hi - in_hi) / 128.0 * strength, -1.0, 1.0), 2)
    shadows_hint = _round(clamp((ref_lo - in_lo) / 128.0 * strength, -1.0, 1.0), 2)

    # Preview white-balance multipliers: direct per-channel ratios needed after exposure + contrast
    # to reach the reference means (clamped to a physically plausible range, blended by strength).
    # The editor temperature/tint percentages above are the portable translation of these ratios.
    base_mean = [((in_mean[i] * applied_gain - 128.0) * contrast) + 128.0 for i in range(3)]
    wb_preview_unclamped = [ref_mean[i] / max(base_mean[i], 1.0) for i in range(3)]
    wb_preview = [clamp(1.0 + (wb_preview_unclamped[i] - 1.0) * strength, 0.4, 2.5) for i in range(3)]
    predicted_mean = [base_mean[i] * wb_preview[i] for i in range(3)]

    return {
        "suggested_grading": {
            "exposure": ev,
            "contrast": contrast,
            "saturation": saturation,
            "temperature": int(temperature),
            "tint": int(tint),
        },
        "hints": {
            "highlights": highlights_hint,
            "shadows": shadows_hint,
            "vibrance": 0.0,
            "note": "highlights/shadows are optional fine-tuning hints; re-check after applying the primary grade.",
        },
        "derived": {
            "strength": _round(strength, 3),
            "luminance_gain_linear": _round(luma_gain, 4),
            "exposure_gain_linear": _round(applied_gain, 4),
            "raw_exposure_stops": _round(raw_ev, 3),
            "raw_contrast_ratio": _round(raw_contrast, 3),
            "raw_saturation_ratio": _round(raw_sat, 3),
            "raw_temperature_pct": _round(raw_temp, 2),
            "raw_tint_pct": _round(raw_tint, 2),
            "white_balance_channel_ratios": [_round(r, 4) for r in ratios],
            "white_balance_preview_multipliers": [_round(m, 4) for m in wb_preview],
            "white_balance_preview_multipliers_unclamped": [_round(m, 4) for m in wb_preview_unclamped],
            "predicted_mean_rgb": [_round(v, 1) for v in predicted_mean],
            "reference_mean_rgb": [_round(v, 1) for v in ref_mean],
        },
        "clamps_applied": clamps,
    }


def render_preview(img: Any, grading: Dict[str, Any], Image, ImageEnhance: Any, max_width: int = 1280) -> Any:
    """Apply an approximate grade with Pillow C-level operations (per-channel LUT + saturation)."""
    work = img.convert("RGB")
    if work.width > max_width:
        height = max(1, int(round(work.height * max_width / work.width)))
        work = work.resize((max_width, height))
    values = grading["suggested_grading"]
    ev = float(values["exposure"])
    contrast = float(values["contrast"])
    saturation = float(values["saturation"])
    gain = 2.0 ** ev
    wb = [float(v) for v in grading["derived"]["white_balance_preview_multipliers"]]

    def make_lut(channel: int) -> List[int]:
        lut = []
        mult = gain * wb[channel]
        for value in range(256):
            graded = ((value * mult - 128.0) * contrast) + 128.0
            lut.append(int(round(clamp(graded, 0.0, 255.0))))
        return lut

    bands = work.split()
    graded_bands = [bands[i].point(make_lut(i)) for i in range(3)]
    merged = Image.merge("RGB", graded_bands)
    if abs(saturation - 1.0) > 1e-3:
        merged = ImageEnhance.Color(merged).enhance(saturation)
    return merged


def match_color(
    input_path: str,
    reference_path: str,
    output_path: Optional[str],
    strength: float = 1.0,
    time_sec: float = 0.0,
    reference_time_sec: float = 0.0,
    ffmpeg: Optional[str] = None,
    ffprobe: Optional[str] = None,
    max_preview_width: int = 1280,
) -> Dict[str, Any]:
    started = time.time()
    Image, ImageEnhance, ImageStat, pillow_version = _load_pillow()
    from _vizpex_common import find_binary

    ffmpeg_bin = ffmpeg or find_binary(None, "VIZPEX_FFMPEG", ["ffmpeg"])
    ffprobe_bin = ffprobe or find_binary(None, "VIZPEX_FFPROBE", ["ffprobe"])

    input_img = load_frame(input_path, time_sec, ffmpeg_bin, ffprobe_bin, "input")
    reference_img = load_frame(reference_path, reference_time_sec, ffmpeg_bin, ffprobe_bin, "reference")
    input_stats = image_stats(input_img, ImageStat)
    ref_stats = image_stats(reference_img, ImageStat)
    grading = compute_grading(input_stats, ref_stats, strength)

    preview_info: Optional[Dict[str, Any]] = None
    if output_path:
        preview = render_preview(input_img, grading, Image, ImageEnhance, max_width=max_preview_width)
        preview_stats = image_stats(preview, ImageStat)
        out_abs = os.path.abspath(output_path)
        os.makedirs(os.path.dirname(out_abs) or ".", exist_ok=True)
        ext = os.path.splitext(out_abs)[1].lower()
        try:
            if ext in (".jpg", ".jpeg"):
                preview.save(out_abs, "JPEG", quality=92, optimize=True)
            else:
                preview.save(out_abs)
        except Exception as exc:
            raise ScriptError("PREVIEW_WRITE_FAILED", f"Could not write preview image to {out_abs}: {exc}")
        preview_info = {
            "path": out_abs,
            "width": preview.width,
            "height": preview.height,
            "bytes": os.path.getsize(out_abs),
            "after_mean_rgb": [_round(v, 1) for v in preview_stats["mean_rgb"]],
            "after_luma_mean": _round(preview_stats["luma_mean"], 2),
            "after_saturation_mean": _round(preview_stats["saturation_mean"], 2),
            "residual_mean_rgb_delta": [_round(preview_stats["mean_rgb"][i] - ref_stats["mean_rgb"][i], 1) for i in range(3)],
        }

    return {
        "ok": True,
        "script": "match_color.py",
        "input": {"path": os.path.abspath(input_path), "time_sec": round(time_sec, 3), "stats": _clean_stats(input_stats)},
        "reference": {"path": os.path.abspath(reference_path), "time_sec": round(reference_time_sec, 3), "stats": _clean_stats(ref_stats)},
        "suggested_grading": grading["suggested_grading"],
        "hints": grading["hints"],
        "derived": grading["derived"],
        "clamps_applied": grading["clamps_applied"],
        "preview": preview_info,
        "tool_hint": "Apply with vizpex.clip.set_exposure, vizpex.clip.set_contrast, vizpex.clip.set_saturation, vizpex.clip.set_temperature and vizpex.clip.set_tint (each needs expected_revision), then re-extract a frame and compare.",
        "dependencies": {"pillow": pillow_version},
        "duration_ms": int((time.time() - started) * 1000),
    }


def _clean_stats(stats: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for key, value in stats.items():
        if isinstance(value, float):
            out[key] = _round(value, 2)
        elif isinstance(value, list):
            out[key] = [_round(v, 2) for v in value]
        else:
            out[key] = value
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Compute grading offsets that match an input frame's colour to a reference frame or video.")
    parser.add_argument("--input", required=True, help="Input frame image or video (sampled at --time).")
    parser.add_argument("--reference", required=True, help="Reference frame image or video (sampled at --reference-time).")
    parser.add_argument("--output", default=None, help="Optional path for the graded preview image.")
    parser.add_argument("--strength", type=float, default=1.0, help="Blend factor 0-1 (0 = no change, 1 = full match; default 1).")
    parser.add_argument("--time", type=float, default=0.0, help="Timestamp in seconds when --input is a video (default 0).")
    parser.add_argument("--reference-time", type=float, default=0.0, dest="reference_time", help="Timestamp for a reference video (default 0).")
    parser.add_argument("--ffmpeg", default=None)
    parser.add_argument("--ffprobe", default=None)
    parser.add_argument("--max-preview-width", type=int, default=1280, dest="max_preview_width")
    parser.add_argument("--json", action="store_true", help="JSON is always printed; accepted for consistency.")
    args = parser.parse_args()

    try:
        if not (0.0 <= args.strength <= 1.0):
            raise ScriptError("INVALID_ARGUMENTS", "--strength must be between 0 and 1.")
        result = match_color(
            input_path=args.input,
            reference_path=args.reference,
            output_path=args.output,
            strength=args.strength,
            time_sec=max(0.0, args.time),
            reference_time_sec=max(0.0, args.reference_time),
            ffmpeg=args.ffmpeg,
            ffprobe=args.ffprobe,
            max_preview_width=max(160, args.max_preview_width),
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
        return  # unreachable
    emit(result, 0)


if __name__ == "__main__":
    main()
