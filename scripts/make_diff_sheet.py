#!/usr/bin/env python3
"""Build the side-by-side visual diff sheet for reference-clone Phase C.

For each timestamp a row is rendered with the REFERENCE frame on the LEFT and
the OUTPUT frame on the RIGHT, with column labels and a timestamp badge. The
script also measures per-row average RGB, colour distance and mean absolute
pixel difference, and prints one JSON document on stdout:

  {"ok": true, "out": "/path/visual_diff.jpg", "width": 1040, "height": 1800,
   "rows": [{"time_sec": 0.5, "ref_avg_rgb": [23, 24, 31],
             "out_avg_rgb": [31, 29, 30], "mean_abs_diff": 14.23,
             "color_distance": 11.87, "row_y": 132}],
   "mean_abs_diff": 13.7, "mean_color_distance": 10.2,
   "timestamps_sec": [...], "renderer": "pillow"}

Requires Pillow (pip install Pillow); uses ffmpeg/ffprobe to extract frames.

Usage:
  python3 scripts/make_diff_sheet.py --reference ref.mp4 --output-video out.mp4
      --out visual_diff.jpg --timestamps 0.5,1.5,2.5,3.5,4.5,5.5
      [--left-label "LEFT · REFERENCE"] [--right-label "RIGHT · OUTPUT"]
      [--ffmpeg PATH] [--ffprobe PATH] [--frame-width 480] [--frame-height 270]
      [--max-rows 8] [--quality 88] [--json]
"""

from __future__ import annotations

import argparse
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import ScriptError, clamp, emit, fail, find_binary, rnd, run_command  # noqa: E402

BG = (11, 12, 16)
PANEL = (18, 20, 27)
BORDER = (44, 49, 63)
TEXT = (244, 246, 252)
MUTED = (150, 158, 178)
LEFT_ACCENT = (125, 211, 252)
RIGHT_ACCENT = (253, 224, 71)
BADGE_BG = (11, 12, 16)

FONT_CANDIDATES_BOLD = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/arial.ttf",
]
FONT_CANDIDATES_REGULAR = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans.ttf",
    "C:/Windows/Fonts/arial.ttf",
]


def load_font(size: int, bold: bool = True) -> Any:
    from PIL import ImageFont  # type: ignore

    for candidate in FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES_REGULAR:
        if os.path.isfile(candidate):
            try:
                return ImageFont.truetype(candidate, size)
            except Exception:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def fmt_sec(value: float) -> str:
    return f"{value:.3f}".rstrip("0").rstrip(".") + "s"


def probe_duration(ffprobe: str, path: str) -> Optional[float]:
    try:
        code, stdout, _err = run_command(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
            timeout=30.0,
        )
    except ScriptError:
        return None
    if code != 0:
        return None
    try:
        value = float(stdout.strip())
    except ValueError:
        return None
    return value if math.isfinite(value) and value > 0 else None


def extract_frame(ffmpeg: str, path: str, time_sec: float, width: int, height: int) -> Optional[Any]:
    """Return a Pillow RGB image for the frame at time_sec, or None."""
    from PIL import Image  # type: ignore

    cmd = [
        ffmpeg, "-v", "error", "-nostdin", "-ss", f"{max(0.0, time_sec):.3f}", "-i", path,
        "-frames:v", "1", "-vf", f"scale={width}:{height}:flags=lanczos", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    try:
        code, raw, _err = run_command(cmd, timeout=60.0, binary_stdout=True)
    except ScriptError:
        return None
    expected = width * height * 3
    if code != 0 or not raw or len(raw) < expected:
        return None
    return Image.frombytes("RGB", (width, height), bytes(raw[:expected]))


def frame_stats(image: Any) -> Tuple[List[int], float]:
    """Return (average RGB, luma standard deviation proxy)."""
    from PIL import ImageStat  # type: ignore

    stat = ImageStat.Stat(image.convert("RGB"))
    avg = [int(round(v)) for v in stat.mean[:3]]
    return avg, sum(stat.stddev[:3]) / 3.0


def diff_stats(ref_img: Any, out_img: Any) -> Tuple[float, float, List[int], List[int]]:
    from PIL import ImageChops, ImageStat  # type: ignore

    ref_rgb, _ = frame_stats(ref_img)
    out_rgb, _ = frame_stats(out_img)
    diff = ImageChops.difference(ref_img.convert("RGB"), out_img.convert("RGB"))
    stat = ImageStat.Stat(diff)
    mean_abs = sum(stat.mean[:3]) / 3.0
    distance = math.sqrt(sum((a - b) ** 2 for a, b in zip(ref_rgb, out_rgb)))
    return mean_abs, distance, ref_rgb, out_rgb


def placeholder(width: int, height: int, label: str) -> Any:
    from PIL import Image, ImageDraw  # type: ignore

    image = Image.new("RGB", (width, height), (24, 26, 34))
    draw = ImageDraw.Draw(image)
    font = load_font(max(14, width // 26), bold=False)
    draw.text((width // 2, height // 2), label, fill=MUTED, font=font, anchor="mm")
    return image


def build_sheet(
    reference: str,
    output_video: str,
    out_path: str,
    timestamps: Sequence[float],
    left_label: str = "LEFT · REFERENCE",
    right_label: str = "RIGHT · OUTPUT",
    ffmpeg: Optional[str] = None,
    ffprobe: Optional[str] = None,
    frame_width: int = 480,
    frame_height: int = 270,
    max_rows: int = 8,
    quality: int = 88,
    title: Optional[str] = None,
) -> Dict[str, Any]:
    started = time.time()
    try:
        from PIL import Image, ImageDraw  # type: ignore
    except Exception as exc:
        raise ScriptError(
            "DEPENDENCY_MISSING",
            "Pillow is required to render the visual diff sheet. Install it with: pip install Pillow",
            {"missing": "PIL", "import_error": str(exc)},
        )

    if not os.path.isfile(reference):
        raise ScriptError("REFERENCE_NOT_FOUND", f"Reference video not found: {reference}")
    if not os.path.isfile(output_video):
        raise ScriptError("OUTPUT_NOT_FOUND", f"Output video not found: {output_video}")
    if not timestamps:
        raise ScriptError("INVALID_ARGUMENTS", "At least one timestamp is required.")
    if len(timestamps) > max_rows:
        raise ScriptError("INVALID_ARGUMENTS", f"Too many timestamps ({len(timestamps)}); at most {max_rows} rows fit on one sheet.")
    if any(not math.isfinite(t) or t < 0 for t in timestamps):
        raise ScriptError("INVALID_ARGUMENTS", "Timestamps must be finite and non-negative.")
    if sorted(timestamps) != list(timestamps):
        raise ScriptError("INVALID_ARGUMENTS", "Timestamps must be provided in ascending order.")

    ffmpeg_bin = ffmpeg or find_binary(None, "VIZPEX_FFMPEG", ["ffmpeg"])
    ffprobe_bin = ffprobe or find_binary(None, "VIZPEX_FFPROBE", ["ffprobe"])
    if not ffmpeg_bin:
        raise ScriptError("FFMPEG_NOT_FOUND", "FFmpeg was not found. Install it or set VIZPEX_FFMPEG.")
    if not ffprobe_bin:
        ffprobe_bin = ffmpeg_bin  # durations become unavailable; frames still extract.

    frame_width = int(clamp(frame_width, 240, 960))
    frame_height = int(clamp(frame_height, 135, 540))
    ref_duration = probe_duration(ffprobe_bin, reference)
    out_duration = probe_duration(ffprobe_bin, output_video)

    pad = 28
    gap_x = 16
    row_gap = 26
    header_h = 92
    col_label_h = 44
    badge_h = 30
    grid_top = header_h + col_label_h
    sheet_width = pad * 2 + frame_width * 2 + gap_x
    sheet_height = grid_top + len(timestamps) * (frame_height + row_gap) + pad - row_gap
    sheet = Image.new("RGB", (sheet_width, sheet_height), BG)
    draw = ImageDraw.Draw(sheet)

    f_title = load_font(24, bold=True)
    f_sub = load_font(15, bold=False)
    f_col = load_font(20, bold=True)
    f_badge = load_font(16, bold=True)
    f_small = load_font(13, bold=False)

    title_text = title or "VISUAL DIFF SHEET — reference vs output"
    draw.text((pad, 22), title_text, fill=TEXT, font=f_title, anchor="la")
    subtitle = f"{len(timestamps)} timestamps · left = {left_label} · right = {right_label} · generated {time.strftime('%Y-%m-%d %H:%M:%S')}"
    draw.text((pad, 56), subtitle, fill=MUTED, font=f_sub, anchor="la")
    draw.line([(pad, header_h - 8), (sheet_width - pad, header_h - 8)], fill=BORDER, width=1)

    left_x = pad
    right_x = pad + frame_width + gap_x
    # Column label chips
    draw.rounded_rectangle([left_x, header_h, left_x + frame_width, header_h + 34], radius=8, fill=(16, 32, 46), outline=(32, 84, 118), width=1)
    draw.text((left_x + 14, header_h + 17), left_label, fill=LEFT_ACCENT, font=f_col, anchor="lm")
    draw.rounded_rectangle([right_x, header_h, right_x + frame_width, header_h + 34], radius=8, fill=(40, 34, 12), outline=(110, 92, 24), width=1)
    draw.text((right_x + 14, header_h + 17), right_label, fill=RIGHT_ACCENT, font=f_col, anchor="lm")

    rows: List[Dict[str, Any]] = []
    for index, t in enumerate(timestamps):
        row_y = grid_top + index * (frame_height + row_gap)
        ref_t = min(t, max(0.0, ref_duration - 0.04)) if ref_duration else t
        out_t = min(t, max(0.0, out_duration - 0.04)) if out_duration else t
        ref_img = extract_frame(ffmpeg_bin, reference, ref_t, frame_width, frame_height)
        out_img = extract_frame(ffmpeg_bin, output_video, out_t, frame_width, frame_height)
        ref_ok = ref_img is not None
        out_ok = out_img is not None
        if ref_img is None:
            ref_img = placeholder(frame_width, frame_height, "reference frame unavailable")
        if out_img is None:
            out_img = placeholder(frame_width, frame_height, "output frame unavailable")

        if ref_ok and out_ok:
            mean_abs, distance, ref_rgb, out_rgb = diff_stats(ref_img, out_img)
        else:
            ref_rgb, _ = frame_stats(ref_img)
            out_rgb, _ = frame_stats(out_img)
            mean_abs = None
            distance = math.sqrt(sum((a - b) ** 2 for a, b in zip(ref_rgb, out_rgb)))

        # Panel frames with subtle borders
        for img, x in ((ref_img, left_x), (out_img, right_x)):
            draw.rectangle([x - 2, row_y - 2, x + frame_width + 1, row_y + frame_height + 1], fill=PANEL)
            sheet.paste(img, (x, row_y))
            draw.rectangle([x - 1, row_y - 1, x + frame_width, row_y + frame_height], outline=BORDER, width=1)

        # Timestamp badge overlaid on the top-left of the reference frame
        badge_text = fmt_sec(t)
        bbox = draw.textbbox((0, 0), badge_text, font=f_badge)
        badge_w = (bbox[2] - bbox[0]) + 22
        badge_x, badge_y = left_x + 10, row_y + 10
        draw.rounded_rectangle([badge_x, badge_y, badge_x + badge_w, badge_y + badge_h], radius=8, fill=BADGE_BG, outline=BORDER, width=1)
        draw.text((badge_x + 11, badge_y + badge_h // 2), badge_text, fill=TEXT, font=f_badge, anchor="lm")

        # Row index badge on the top-right of the output frame
        row_text = f"ROW {index + 1}/{len(timestamps)}"
        rb = draw.textbbox((0, 0), row_text, font=f_small)
        rw = (rb[2] - rb[0]) + 18
        rx = right_x + frame_width - rw - 10
        draw.rounded_rectangle([rx, row_y + 10, rx + rw, row_y + 10 + 26], radius=7, fill=BADGE_BG, outline=BORDER, width=1)
        draw.text((rx + rw // 2, row_y + 23), row_text, fill=MUTED, font=f_small, anchor="mm")

        # Metric strip between frames at the bottom of each row (drawn under the frames, in the gap).
        metric_y = row_y + frame_height + 4
        metric_parts = []
        if mean_abs is not None:
            metric_parts.append(f"mean abs diff {mean_abs:.2f}")
        metric_parts.append(f"colour distance {distance:.1f}")
        metric_text = "   ·   ".join(metric_parts)
        draw.text((left_x, metric_y), metric_text, fill=MUTED, font=f_small, anchor="la")
        draw.text(
            (right_x + frame_width, metric_y),
            f"ref avg rgb{tuple(ref_rgb)}  →  out avg rgb{tuple(out_rgb)}",
            fill=MUTED,
            font=f_small,
            anchor="ra",
        )

        rows.append(
            {
                "time_sec": round(float(t), 3),
                "row_y": row_y,
                "ref_available": ref_ok,
                "out_available": out_ok,
                "ref_avg_rgb": ref_rgb,
                "out_avg_rgb": out_rgb,
                "mean_abs_diff": rnd(mean_abs, 3) if mean_abs is not None else None,
                "color_distance": rnd(distance, 3),
            }
        )

    out_abs = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_abs) or ".", exist_ok=True)
    sheet.save(out_abs, "JPEG", quality=int(clamp(quality, 50, 95)), optimize=True, progressive=True)
    size_bytes = os.path.getsize(out_abs)

    diffs = [row["mean_abs_diff"] for row in rows if isinstance(row["mean_abs_diff"], (int, float))]
    distances = [row["color_distance"] for row in rows if isinstance(row["color_distance"], (int, float))]
    return {
        "ok": True,
        "script": "make_diff_sheet.py",
        "renderer": "pillow",
        "out": out_abs,
        "width": sheet_width,
        "height": sheet_height,
        "frame_width": frame_width,
        "frame_height": frame_height,
        "rows": rows,
        "timestamps_sec": [round(float(t), 3) for t in timestamps],
        "left_label": left_label,
        "right_label": right_label,
        "mean_abs_diff": rnd(sum(diffs) / len(diffs), 3) if diffs else None,
        "mean_color_distance": rnd(sum(distances) / len(distances), 3) if distances else None,
        "max_abs_diff": rnd(max(diffs), 3) if diffs else None,
        "reference_duration_sec": rnd(ref_duration, 3),
        "output_duration_sec": rnd(out_duration, 3),
        "bytes": size_bytes,
        "duration_ms": int((time.time() - started) * 1000),
        "layout": "left_column=reference,right_column=output,rows=timestamps",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Render a labelled side-by-side reference vs output visual diff sheet with per-row metrics.")
    parser.add_argument("--reference", required=True, help="Reference video path (LEFT column).")
    parser.add_argument("--output-video", required=True, dest="output_video", help="Output video path (RIGHT column).")
    parser.add_argument("--out", required=True, help="Destination JPEG path (e.g. visual_diff.jpg).")
    parser.add_argument("--timestamps", required=True, help="Comma-separated timestamps in seconds, ascending (one row each).")
    parser.add_argument("--left-label", default="LEFT · REFERENCE", dest="left_label")
    parser.add_argument("--right-label", default="RIGHT · OUTPUT", dest="right_label")
    parser.add_argument("--title", default=None)
    parser.add_argument("--ffmpeg", default=None)
    parser.add_argument("--ffprobe", default=None)
    parser.add_argument("--frame-width", type=int, default=480, dest="frame_width")
    parser.add_argument("--frame-height", type=int, default=270, dest="frame_height")
    parser.add_argument("--max-rows", type=int, default=8, dest="max_rows")
    parser.add_argument("--quality", type=int, default=88)
    parser.add_argument("--json", action="store_true", help="JSON is always printed; accepted for consistency.")
    args = parser.parse_args()

    try:
        timestamps = [float(part.strip()) for part in args.timestamps.split(",") if part.strip() != ""]
    except ValueError:
        fail("INVALID_ARGUMENTS", f"--timestamps must be a comma-separated list of seconds (got '{args.timestamps}').")

    try:
        result = build_sheet(
            reference=args.reference,
            output_video=args.output_video,
            out_path=args.out,
            timestamps=timestamps,
            left_label=args.left_label,
            right_label=args.right_label,
            ffmpeg=args.ffmpeg,
            ffprobe=args.ffprobe,
            frame_width=args.frame_width,
            frame_height=args.frame_height,
            max_rows=args.max_rows,
            quality=args.quality,
            title=args.title,
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
        return  # unreachable
    emit(result, 0)


if __name__ == "__main__":
    main()
