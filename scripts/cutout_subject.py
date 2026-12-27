#!/usr/bin/env python3
"""Cut out the foreground subject from a frame as a transparent PNG.

Primary engine: rembg (U2-Net family, fully local ONNX inference — no paid
APIs, no uploads). Fallback engine: OpenCV GrabCut (when rembg is unavailable
or fails) with a centre-weighted rectangle prior. Optional alpha matting
(--alpha-matting) refines hair/edge transparency with rembg.

Usage:
  python3 scripts/cutout_subject.py --input frame.jpg --output subject_cutout.png
      [--model u2net] [--method auto|rembg|grabcut] [--alpha-matting]
      [--feather-px 1] [--trim] [--time 0] [--ffmpeg PATH] [--ffprobe PATH]
      [--json]

Prints one JSON document on stdout:
  {"ok": true, "output": "...", "method": "rembg", "model": "u2net",
   "width": 1080, "height": 1920, "coverage": 0.31, "bbox": {"x":..,"y":..,"width":..,"height":..},
   "center": [x, y], "mean_rgb": [r, g, b], "soft_edge_ratio": 0.04,
   "trimmed": false, "duration_ms": 1234, ...}

Requires Pillow; rembg (preferred) or opencv-python-headless + numpy (fallback).
"""

from __future__ import annotations

import argparse
import io
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import ScriptError, clamp, emit, fail, log, rnd, run_command  # noqa: E402

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".ppm"}
ALPHA_SOLID = 16
ALPHA_TRANSPARENT = 240


def _load_pillow() -> Tuple[Any, str]:
    try:
        import PIL  # type: ignore
        from PIL import Image  # type: ignore

        return Image, str(getattr(PIL, "__version__", "unknown"))
    except Exception as exc:
        raise ScriptError(
            "DEPENDENCY_MISSING",
            "Pillow is required for subject cutouts. Install it with: pip install Pillow",
            {"missing": "PIL", "import_error": str(exc)},
        )


def load_input_image(path: str, time_sec: float, ffmpeg: Optional[str], ffprobe: Optional[str], Image: Any) -> Any:
    if not os.path.isfile(path):
        raise ScriptError("INPUT_NOT_FOUND", f"Input file not found: {path}")
    ext = os.path.splitext(path)[1].lower()
    if ext in IMAGE_EXTENSIONS:
        try:
            with Image.open(path) as img:
                return img.convert("RGB")
        except Exception as exc:
            raise ScriptError("INPUT_UNREADABLE", f"Could not read input image {path}: {exc}")
    # Video (or unknown type): extract a frame with FFmpeg.
    ffmpeg_bin = ffmpeg or shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise ScriptError("FFMPEG_NOT_FOUND", "FFmpeg is required to extract a frame from a video input.")
    t = max(0.0, float(time_sec))
    if ffprobe:
        try:
            code, out, _err = run_command(
                [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
                timeout=20.0,
            )
            if code == 0:
                duration = float(out.strip())
                if duration > 0.1:
                    t = min(t, max(0.0, duration - 0.05))
        except (ScriptError, ValueError):
            pass
    try:
        code, raw, err = run_command(
            [ffmpeg_bin, "-v", "error", "-nostdin", "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
            timeout=60.0,
            binary_stdout=True,
        )
    except ScriptError as exc:
        raise ScriptError("FRAME_EXTRACT_FAILED", f"Could not run FFmpeg to extract the input frame: {exc.message}")
    if code != 0 or not raw:
        raise ScriptError("FRAME_EXTRACT_FAILED", f"FFmpeg could not extract a frame at {t:.2f}s: {err.decode('utf-8', 'replace').strip()[:200]}")
    try:
        with Image.open(io.BytesIO(raw)) as img:
            return img.convert("RGB")
    except Exception as exc:
        raise ScriptError("FRAME_EXTRACT_FAILED", f"Extracted frame could not be decoded: {exc}")


def cutout_with_rembg(img: Any, model_name: str, alpha_matting: bool) -> Any:
    """Run rembg and return an RGBA Pillow image. Raises on any failure."""
    from PIL import Image  # type: ignore

    from rembg import new_session, remove  # type: ignore

    session = new_session(model_name)
    result = remove(
        img,
        session=session,
        alpha_matting=alpha_matting,
        alpha_matting_foreground_threshold=240,
        alpha_matting_background_threshold=10,
        alpha_matting_erode_size=10,
        post_process_mask=False,
    )
    if isinstance(result, bytes):
        result = Image.open(io.BytesIO(result))
    if not isinstance(result, Image.Image):
        raise RuntimeError("rembg returned an unexpected result type.")
    result = result.convert("RGBA")
    if result.size != img.size:
        result = result.resize(img.size, Image.Resampling.LANCZOS)
    return result


def cutout_with_grabcut(img: Any) -> Any:
    """OpenCV GrabCut fallback with a centre-prior rectangle; returns RGBA Pillow image."""
    try:
        import cv2  # type: ignore
        import numpy as np  # type: ignore
        from PIL import Image  # type: ignore
    except Exception as exc:
        raise ScriptError(
            "DEPENDENCY_MISSING",
            "No cutout engine is available. Install rembg (preferred: pip install rembg onnxruntime) or opencv-python-headless + numpy for the GrabCut fallback.",
            {"missing": ["rembg", "cv2/numpy"], "import_error": str(exc)},
        )

    rgb = np.asarray(img.convert("RGB"))
    height, width = rgb.shape[:2]
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    # Work on a bounded size for speed, then upscale the mask.
    scale = min(1.0, 960.0 / max(height, width))
    if scale < 1.0:
        small = cv2.resize(bgr, (max(8, int(width * scale)), max(8, int(height * scale))), interpolation=cv2.INTER_AREA)
    else:
        small = bgr
    sh, sw = small.shape[:2]
    mask = np.zeros((sh, sw), dtype=np.uint8)
    # Centre prior: subject assumed roughly within the middle 84% box.
    inset_x = max(2, int(sw * 0.08))
    inset_y = max(2, int(sh * 0.05))
    rect = (inset_x, inset_y, max(4, sw - 2 * inset_x), max(4, sh - 2 * inset_y))
    bgd_model = np.zeros((1, 65), dtype=np.float64)
    fgd_model = np.zeros((1, 65), dtype=np.float64)
    try:
        cv2.setRNGSeed(12345)
        cv2.grabCut(small, mask, rect, bgd_model, fgd_model, 6, cv2.GC_INIT_WITH_RECT)
    except Exception as exc:
        raise ScriptError("CUTOUT_FAILED", f"OpenCV GrabCut failed: {exc}")
    fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    kernel = np.ones((5, 5), dtype=np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel)
    # Keep the largest connected foreground component (drops speckles).
    contours, _hier = cv2.findContours(fg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        raise ScriptError("SUBJECT_NOT_FOUND", "GrabCut did not find a foreground subject in this frame.")
    largest = max(contours, key=cv2.contourArea)
    cleaned = np.zeros_like(fg)
    cv2.drawContours(cleaned, [largest], -1, 255, thickness=cv2.FILLED)
    if scale < 1.0:
        cleaned = cv2.resize(cleaned, (width, height), interpolation=cv2.INTER_LINEAR)
    rgba = np.dstack([rgb, cleaned])
    return Image.fromarray(rgba, mode="RGBA")


def feather_alpha(rgba: Any, feather_px: float) -> Any:
    from PIL import Image, ImageFilter  # type: ignore

    if feather_px <= 0:
        return rgba
    r, g, b, a = rgba.split()
    blurred = a.filter(ImageFilter.GaussianBlur(radius=float(feather_px)))
    return Image.merge("RGBA", (r, g, b, blurred))


def alpha_metrics(rgba: Any) -> Dict[str, Any]:
    """Compute coverage, bbox, centre-of-mass, mean foreground RGB and soft-edge ratio."""
    width, height = rgba.size
    alpha = rgba.getchannel("A")
    hist = alpha.histogram()
    total = width * height
    transparent_px = sum(hist[: ALPHA_SOLID + 1])
    opaque_px = sum(hist[ALPHA_TRANSPARENT + 1 :])
    soft_px = total - transparent_px - opaque_px
    coverage = (total - transparent_px) / float(total) if total else 0.0
    bbox = alpha.point(lambda v: 255 if v > ALPHA_SOLID else 0).getbbox()
    if bbox is None:
        return {
            "width": width,
            "height": height,
            "coverage": 0.0,
            "opaque_coverage": 0.0,
            "soft_edge_ratio": 0.0,
            "bbox": None,
            "center": [round(width / 2.0, 1), round(height / 2.0, 1)],
            "mean_rgb": [0, 0, 0],
        }
    x0, y0, x1, y1 = bbox
    # Mean foreground RGB (only where reasonably opaque).
    solid_mask = alpha.point(lambda v: 255 if v > 128 else 0)
    rgb = rgba.convert("RGB")
    mean_rgb = [
        int(round(_masked_mean(rgb.getchannel("R"), solid_mask))),
        int(round(_masked_mean(rgb.getchannel("G"), solid_mask))),
        int(round(_masked_mean(rgb.getchannel("B"), solid_mask))),
    ]
    # Centre of mass of alpha.
    alpha_small = alpha.resize((min(128, width), min(128, height)))
    aw, ah = alpha_small.size
    pixels = alpha_small.tobytes()
    sum_w = 0.0
    sum_x = 0.0
    sum_y = 0.0
    for idx, value in enumerate(pixels):
        if value:
            cx = (idx % aw + 0.5) / aw * width
            cy = (idx // aw + 0.5) / ah * height
            sum_w += value
            sum_x += value * cx
            sum_y += value * cy
    center = [round(sum_x / sum_w, 1), round(sum_y / sum_w, 1)] if sum_w else [round((x0 + x1) / 2.0, 1), round((y0 + y1) / 2.0, 1)]
    return {
        "width": width,
        "height": height,
        "coverage": round(coverage, 4),
        "opaque_coverage": round(opaque_px / float(total), 4) if total else 0.0,
        "soft_edge_ratio": round(soft_px / float(total), 4) if total else 0.0,
        "bbox": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
        "center": center,
        "mean_rgb": mean_rgb,
    }


def _masked_mean(band: Any, mask: Any) -> float:
    """Mean of band values where mask is 255."""
    import numpy as np  # type: ignore

    b = np.asarray(band, dtype=np.float32)
    m = np.asarray(mask, dtype=np.float32) > 0
    if not m.any():
        return 0.0
    return float(b[m].mean())


def trimmed(rgba: Any, margin_ratio: float = 0.02) -> Any:
    width, height = rgba.size
    bbox = rgba.getchannel("A").point(lambda v: 255 if v > ALPHA_SOLID else 0).getbbox()
    if bbox is None:
        return rgba
    x0, y0, x1, y1 = bbox
    mx = int(round((x1 - x0) * margin_ratio))
    my = int(round((y1 - y0) * margin_ratio))
    box = (max(0, x0 - mx), max(0, y0 - my), min(width, x1 + mx), min(height, y1 + my))
    return rgba.crop(box)


def make_cutout(
    input_path: str,
    output_path: str,
    model_name: str = "u2net",
    method: str = "auto",
    alpha_matting: bool = False,
    feather_px: float = 1.0,
    trim: bool = False,
    time_sec: float = 0.0,
    ffmpeg: Optional[str] = None,
    ffprobe: Optional[str] = None,
) -> Dict[str, Any]:
    started = time.time()
    Image, pillow_version = _load_pillow()
    img = load_input_image(input_path, time_sec, ffmpeg, ffprobe, Image)

    attempts: List[Dict[str, Any]] = []
    chosen: Optional[Any] = None
    used_method: Optional[str] = None
    used_model: Optional[str] = None

    want_rembg = method in ("auto", "rembg")
    want_grabcut = method in ("auto", "grabcut")

    if want_rembg:
        try:
            candidate = cutout_with_rembg(img, model_name, alpha_matting)
            metrics_try = alpha_metrics(candidate)
            if metrics_try["coverage"] >= 0.002:
                chosen = candidate
                used_method = "rembg"
                used_model = model_name
                attempts.append({"method": "rembg", "model": model_name, "ok": True, "coverage": metrics_try["coverage"]})
            else:
                attempts.append({"method": "rembg", "model": model_name, "ok": False, "error": "rembg returned an empty mask"})
        except Exception as exc:
            attempts.append({"method": "rembg", "model": model_name, "ok": False, "error": f"{type(exc).__name__}: {exc}"})
            if method == "rembg":
                raise ScriptError(
                    "CUTOUT_FAILED",
                    f"rembg could not generate a cutout: {exc}",
                    {"method": "rembg", "model": model_name, "attempts": attempts, "hint": "Install rembg + onnxruntime and ensure the model can be loaded, or use --method grabcut."},
                )

    if chosen is None and want_grabcut:
        try:
            candidate = cutout_with_grabcut(img)
            metrics_try = alpha_metrics(candidate)
            if metrics_try["coverage"] < 0.005:
                raise ScriptError("SUBJECT_NOT_FOUND", "GrabCut found an almost empty foreground mask.")
            if metrics_try["coverage"] > 0.97:
                raise ScriptError("SUBJECT_NOT_FOUND", "GrabCut kept almost the entire frame; no distinct subject was found.")
            chosen = candidate
            used_method = "grabcut"
            used_model = "grabcut-centre-prior"
            attempts.append({"method": "grabcut", "ok": True, "coverage": metrics_try["coverage"]})
        except ScriptError as exc:
            attempts.append({"method": "grabcut", "ok": False, "error": exc.message})
            if chosen is None:
                detail = "; ".join(f"{a['method']}: {a.get('error', 'failed')}" for a in attempts)
                raise ScriptError(exc.code, f"Subject cutout failed. {detail}", {"attempts": attempts})
        except Exception as exc:
            attempts.append({"method": "grabcut", "ok": False, "error": f"{type(exc).__name__}: {exc}"})
            if chosen is None:
                detail = "; ".join(f"{a['method']}: {a.get('error', 'failed')}" for a in attempts)
                raise ScriptError("CUTOUT_FAILED", f"No cutout engine succeeded. {detail}", {"attempts": attempts})

    if chosen is None:
        raise ScriptError("CUTOUT_FAILED", "No cutout engine produced a mask.", {"attempts": attempts})

    if feather_px and feather_px > 0:
        chosen = feather_alpha(chosen, clamp(feather_px, 0.0, 16.0))

    source_width, source_height = chosen.size
    if trim:
        chosen = trimmed(chosen)

    metrics = alpha_metrics(chosen)
    if metrics["coverage"] > 0.985:
        raise ScriptError(
            "CUTOUT_FAILED",
            "The generated mask covers almost the whole frame, so no background was removed. Check that the subject is clearly separated from the background.",
            {"attempts": attempts, "coverage": metrics["coverage"]},
        )
    if metrics["coverage"] < 0.002:
        raise ScriptError(
            "SUBJECT_NOT_FOUND",
            "No foreground subject was detected in the input frame.",
            {"attempts": attempts, "coverage": metrics["coverage"]},
        )

    out_abs = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(out_abs) or ".", exist_ok=True)
    try:
        chosen.save(out_abs, "PNG", optimize=True)
    except Exception as exc:
        raise ScriptError("OUTPUT_WRITE_FAILED", f"Could not write the cutout PNG to {out_abs}: {exc}")

    result: Dict[str, Any] = {
        "ok": True,
        "script": "cutout_subject.py",
        "output": out_abs,
        "input": os.path.abspath(input_path),
        "method": used_method,
        "model": used_model,
        "engine_attempts": attempts,
        "source_width": source_width,
        "source_height": source_height,
        "width": metrics["width"],
        "height": metrics["height"],
        "coverage": metrics["coverage"],
        "coverage_percent": round(metrics["coverage"] * 100.0, 2),
        "opaque_coverage": metrics["opaque_coverage"],
        "soft_edge_ratio": metrics["soft_edge_ratio"],
        "bbox": metrics["bbox"],
        "center": metrics["center"],
        "center_normalized": [round(metrics["center"][0] / metrics["width"], 4), round(metrics["center"][1] / metrics["height"], 4)],
        "mean_rgb": metrics["mean_rgb"],
        "has_alpha": True,
        "alpha_matting": bool(alpha_matting and used_method == "rembg"),
        "feather_px": round(float(feather_px), 2),
        "trimmed": bool(trim),
        "bytes": os.path.getsize(out_abs),
        "dependencies": {"pillow": pillow_version, "rembg": used_method == "rembg"},
        "duration_ms": int((time.time() - started) * 1000),
        "next": "Inspect the PNG alpha, then place it as an overlay layer above your background (e.g. LayeredSubjectScene or a higher video track).",
    }
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Cut out the foreground subject from a frame as a transparent PNG (rembg, with GrabCut fallback).")
    parser.add_argument("--input", required=True, help="Input frame image (or video sampled at --time).")
    parser.add_argument("--output", required=True, help="Destination RGBA PNG path.")
    parser.add_argument("--model", default="u2net", help="rembg model name (default u2net; e.g. u2netp, isnet-general-use, u2net_human_seg).")
    parser.add_argument("--method", default="auto", choices=["auto", "rembg", "grabcut"], help="Cutout engine (default auto: rembg then GrabCut).")
    parser.add_argument("--alpha-matting", action="store_true", dest="alpha_matting", help="Enable rembg alpha matting for finer hair/edge transparency (slower).")
    parser.add_argument("--feather-px", type=float, default=1.0, dest="feather_px", help="Gaussian feather radius for the alpha edge (default 1.0; 0 disables).")
    parser.add_argument("--trim", action="store_true", help="Crop the output to the subject bounding box (plus 2%% margin).")
    parser.add_argument("--time", type=float, default=0.0, help="Timestamp in seconds when --input is a video (default 0).")
    parser.add_argument("--ffmpeg", default=None)
    parser.add_argument("--ffprobe", default=None)
    parser.add_argument("--json", action="store_true", help="JSON is always printed; accepted for consistency.")
    args = parser.parse_args()

    try:
        result = make_cutout(
            input_path=args.input,
            output_path=args.output,
            model_name=args.model,
            method=args.method,
            alpha_matting=args.alpha_matting,
            feather_px=args.feather_px,
            trim=args.trim,
            time_sec=max(0.0, args.time),
            ffmpeg=args.ffmpeg,
            ffprobe=args.ffprobe,
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
        return  # unreachable
    except Exception as exc:  # pragma: no cover - defensive top-level guard
        log(f"unexpected error: {exc}")
        fail("CUTOUT_FAILED", f"Unexpected cutout error: {exc}")
        return
    emit(result, 0)


if __name__ == "__main__":
    main()
