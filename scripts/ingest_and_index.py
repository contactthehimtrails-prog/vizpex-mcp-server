#!/usr/bin/env python3
"""Scan the 30-leaf Vizpex asset library and build assets_manifest.json (v2.0).

For every media file in the 29 content leaf folders (99_Normalized_Cache is
never catalogued) the script computes size + sha256, probes media metadata with
ffprobe, measures SFX/music peak level and peak offset with ffmpeg, matches the
file against the starter catalog (assets-schema/catalog.json) and writes:

  <root>/assets_manifest.json   manifest schema v2.0 (validated by the server)
  <root>/catalog_index.json     per-catalog-slot presence + unmatched files

Usage:
  python3 scripts/ingest_and_index.py --root DIR [--catalog catalog.json]
      [--ffmpeg PATH] [--ffprobe PATH] [--no-probe] [--no-peak-detect] [--json]

Standard library only (FFmpeg/ffprobe are invoked as subprocesses).
"""

from __future__ import annotations

import argparse
import array
import json
import math
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import (  # noqa: E402
    ScriptError,
    emit,
    fail,
    find_binary,
    iso_now,
    read_json_file,
    rnd,
    run_command,
    sha256_file,
    write_json_file,
)

LEAF_FOLDERS = [
    "01_BRoll/broll_people",
    "01_BRoll/broll_city",
    "01_BRoll/broll_nature",
    "01_BRoll/broll_tech",
    "02_SFX/transitions",
    "02_SFX/impacts",
    "02_SFX/whooshes",
    "02_SFX/ui_clicks",
    "02_SFX/ambience",
    "03_Music/trending_beats",
    "03_Music/cinematic",
    "03_Music/lofi_vlog",
    "04_MOGRTs/titles_lower_thirds",
    "04_MOGRTs/social_overlays",
    "04_MOGRTs/subscribe_ctas",
    "05_Overlays/film_grain",
    "05_Overlays/light_leaks",
    "05_Overlays/dust_scratches",
    "06_LUTs/cinematic",
    "06_LUTs/social_pop",
    "07_Graphics_Icons/arrows_annotations",
    "07_Graphics_Icons/emoji_stickers",
    "07_Graphics_Icons/shapes_badges",
    "07_Graphics_Icons/social_ui",
    "08_Textures_Paper/paper_grain",
    "08_Textures_Paper/torn_edges",
    "09_Fonts/font_packs",
    "10_Rendered_Alpha_VFX/alpha_overlays",
    "11_Premiere_FX_Templates/fx_packs",
    "99_Normalized_Cache",
]
CONTENT_LEAF_FOLDERS = [leaf for leaf in LEAF_FOLDERS if leaf != "99_Normalized_Cache"]
KIND_BY_TOP = {
    "01_BRoll": "broll",
    "02_SFX": "sfx",
    "03_Music": "music",
    "04_MOGRTs": "mogrt",
    "05_Overlays": "overlay",
    "06_LUTs": "lut",
    "07_Graphics_Icons": "graphic",
    "08_Textures_Paper": "texture",
    "09_Fonts": "font",
    "10_Rendered_Alpha_VFX": "alpha_vfx",
    "11_Premiere_FX_Templates": "fx_template",
    "99_Normalized_Cache": "cache",
}
EXTENSIONS_BY_KIND = {
    "broll": {"mp4", "mov", "webm", "mkv", "m4v"},
    "sfx": {"wav", "mp3", "m4a", "aac", "flac", "ogg", "aiff", "aif"},
    "music": {"wav", "mp3", "m4a", "aac", "flac", "ogg", "aiff", "aif"},
    "mogrt": {"mogrt", "json", "zip"},
    "overlay": {"mp4", "mov", "webm", "mkv", "png"},
    "lut": {"cube", "3dl", "look", "json"},
    "graphic": {"svg", "png", "webp", "json", "gif"},
    "texture": {"png", "jpg", "jpeg", "webp", "mp4", "mov", "webm", "tif", "tiff"},
    "font": {"ttf", "otf", "woff2", "woff", "json"},
    "alpha_vfx": {"mov", "webm", "mkv", "mp4", "png", "zip", "json"},
    "fx_template": {"zip", "mogrt", "prproj", "json", "aegraphic", "aep"},
}
AUDIO_KINDS = {"sfx", "music"}
PEAK_SAMPLE_RATE = 8000
PEAK_MAX_SECONDS = 900


def kind_for_folder(folder: str) -> str:
    return KIND_BY_TOP.get(folder.split("/")[0], "broll")


def tokenize(text: str) -> List[str]:
    return [tok for tok in re.split(r"[^a-z0-9]+", text.lower()) if len(tok) >= 2]


def prettify_title(stem: str) -> str:
    cleaned = re.sub(r"[_\-]+", " ", stem)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return "Untitled asset"
    return " ".join(word.capitalize() if not word.isupper() else word for word in cleaned.split(" "))[:120]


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
        if d == 0:
            return None
        result = n / d
        return rnd(result, 3)
    try:
        return rnd(float(value), 3)
    except ValueError:
        return None


def probe_media(ffprobe: str, path: str, timeout: float) -> Dict[str, Any]:
    """Run ffprobe and return {video, audio, format} stream summaries."""
    code, stdout, stderr = run_command(
        [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        timeout=timeout,
    )
    if code != 0:
        raise ScriptError("FFPROBE_FAILED", f"ffprobe could not read {os.path.basename(path)}: {stderr.strip()[:300]}")
    try:
        data = json.loads(stdout)
    except ValueError:
        raise ScriptError("FFPROBE_FAILED", f"ffprobe returned invalid JSON for {os.path.basename(path)}.")
    video = None
    audio = None
    for stream in data.get("streams", []) or []:
        codec_type = stream.get("codec_type")
        if codec_type == "video" and video is None:
            disposition = stream.get("disposition") or {}
            if disposition.get("attached_pic"):
                continue
            video = {
                "width": int(stream["width"]) if stream.get("width") else None,
                "height": int(stream["height"]) if stream.get("height") else None,
                "fps": parse_fraction(stream.get("avg_frame_rate")) or parse_fraction(stream.get("r_frame_rate")),
                "codec": stream.get("codec_name"),
                "pix_fmt": stream.get("pix_fmt"),
                "duration": rnd(stream.get("duration"), 3),
                "tags": stream.get("tags") or {},
                "side_data": stream.get("side_data_list") or [],
            }
        elif codec_type == "audio" and audio is None:
            audio = {
                "channels": int(stream["channels"]) if stream.get("channels") else None,
                "sample_rate": int(stream["sample_rate"]) if stream.get("sample_rate") else None,
                "codec": stream.get("codec_name"),
                "duration": rnd(stream.get("duration"), 3),
            }
    fmt = data.get("format") or {}
    return {"video": video, "audio": audio, "format": {"duration": rnd(fmt.get("duration"), 3), "format_name": fmt.get("format_name")}}


def detect_peak(ffmpeg: str, path: str, timeout: float) -> Tuple[Optional[float], Optional[float]]:
    """Return (peak_offset_sec, peak_db) by decoding mono 16-bit PCM at 8 kHz."""
    code, raw, stderr = run_command(
        [
            ffmpeg,
            "-v",
            "error",
            "-nostdin",
            "-t",
            str(PEAK_MAX_SECONDS),
            "-i",
            path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(PEAK_SAMPLE_RATE),
            "-f",
            "s16le",
            "-acodec",
            "pcm_s16le",
            "-",
        ],
        timeout=timeout,
        binary_stdout=True,
    )
    if code != 0 or not raw:
        return None, None
    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    if sys.byteorder == "big":
        samples.byteswap()
    if len(samples) == 0:
        return None, None
    peak_abs = 0
    peak_index = 0
    # max(range, key=...) on 7.2M samples is workable but slower than a tight loop chunk scan.
    for index, sample in enumerate(samples):
        value = -sample if sample < 0 else sample
        if value > peak_abs:
            peak_abs = value
            peak_index = index
    peak_offset = round(peak_index / float(PEAK_SAMPLE_RATE), 3)
    peak_db = round(20.0 * math.log10(peak_abs / 32768.0), 2) if peak_abs > 0 else None
    return peak_offset, peak_db


def looks_like_alpha(video: Dict[str, Any], ext: str) -> bool:
    if ext in ("png", "webp", "svg", "gif"):
        return True
    pix_fmt = (video.get("pix_fmt") or "").lower()
    codec = (video.get("codec") or "").lower()
    if any(pix_fmt.startswith(prefix) for prefix in ("yuva", "rgba", "bgra", "argb", "abgr", "ya", "gbrap", "pal8")):
        return True
    tags = {str(k).lower(): str(v) for k, v in (video.get("tags") or {}).items()}
    if tags.get("alpha_mode", "").lower() in ("1", "straight", "premultiplied"):
        return True
    for side in video.get("side_data") or []:
        if isinstance(side, dict) and "alpha" in str(side.get("side_data_type", "")).lower():
            return True
    return codec in ("qtrle", "png") and ext in ("mov", "webm", "mkv")


def load_catalog(path: Optional[str]) -> Optional[Dict[str, Any]]:
    if not path:
        return None
    catalog = read_json_file(path)
    if not isinstance(catalog, dict) or not isinstance(catalog.get("entries"), list):
        raise ScriptError("CATALOG_INVALID", f"Catalog at {path} is missing an entries array.")
    return catalog


def match_catalog_entry(
    basename: str,
    stem: str,
    folder: str,
    catalog_entries: List[Dict[str, Any]],
    by_filename: Dict[str, Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    lower = basename.lower()
    if lower in by_filename:
        return by_filename[lower]
    lower_stem = stem.lower()
    for entry in catalog_entries:
        filename = str(entry.get("filename", "")).lower()
        if filename and os.path.splitext(filename)[0] == lower_stem:
            return entry
    file_tokens = set(tokenize(stem))
    if not file_tokens:
        return None
    best: Optional[Dict[str, Any]] = None
    best_score = 0.0
    for entry in catalog_entries:
        if entry.get("folder") != folder:
            continue
        cat_tokens = set(tokenize(os.path.splitext(str(entry.get("filename", "")))[0]))
        if not cat_tokens:
            continue
        overlap = len(file_tokens & cat_tokens)
        if overlap == 0:
            continue
        score = overlap / float(len(cat_tokens))
        if score > best_score:
            best_score = score
            best = entry
    return best if best_score >= 0.5 else None


def empty_counts() -> Dict[str, Any]:
    return {"total": 0, "by_kind": {}, "by_folder": {}, "total_bytes": 0, "total_duration_sec": 0}


def ingest(
    root: str,
    catalog_path: Optional[str],
    ffmpeg: Optional[str],
    ffprobe: Optional[str],
    probe: bool = True,
    peak_detect: bool = True,
    timeout: float = 120.0,
) -> Dict[str, Any]:
    started = time.time()
    root_path = Path(os.path.abspath(os.path.expanduser(root)))
    if not root_path.is_dir():
        raise ScriptError("ROOT_NOT_FOUND", f"Asset root does not exist: {root_path}. Run setup_folders.py first.")
    catalog = load_catalog(catalog_path)
    catalog_entries: List[Dict[str, Any]] = list(catalog.get("entries", [])) if catalog else []
    by_filename: Dict[str, Dict[str, Any]] = {}
    for entry in catalog_entries:
        filename = str(entry.get("filename", "")).lower()
        if filename:
            by_filename[filename] = entry

    manifest_path = root_path / "assets_manifest.json"
    existing = read_json_file(str(manifest_path))
    if isinstance(existing, dict) and existing.get("library") == "reel-studio-import":
        raise ScriptError(
            "INCOMPATIBLE_ASSET_LAYOUT",
            "This root uses an imported Reel Studio inventory, not the 30-folder Vizpex layout. "
            "The inventory was not changed; use a separate Vizpex asset root for ingest.",
        )
    previous_entries: Dict[str, Dict[str, Any]] = {}
    if isinstance(existing, dict) and isinstance(existing.get("entries"), list):
        for item in existing["entries"]:
            if isinstance(item, dict) and isinstance(item.get("rel_path"), str):
                previous_entries[item["rel_path"]] = item

    entries: List[Dict[str, Any]] = []
    warnings: List[str] = []
    skipped: List[Dict[str, str]] = []
    rel_paths_seen = set()
    now = iso_now()

    for folder in CONTENT_LEAF_FOLDERS:
        leaf_dir = root_path / folder
        if not leaf_dir.is_dir():
            continue
        kind = kind_for_folder(folder)
        allowed_exts = EXTENSIONS_BY_KIND[kind]
        for dirpath, dirnames, filenames in os.walk(leaf_dir):
            dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
            for filename in sorted(filenames):
                if filename.startswith(".") or filename.endswith((".tmp", ".part", ".crdownload")):
                    continue
                source_path = Path(dirpath) / filename
                ext = source_path.suffix.lower().lstrip(".")
                rel_path = source_path.relative_to(root_path).as_posix()
                try:
                    if source_path.is_symlink():
                        skipped.append({"rel_path": rel_path, "reason": "symbolic links are not ingested"})
                        continue
                    source_path.resolve().relative_to(root_path.resolve())
                except (OSError, ValueError, RuntimeError):
                    skipped.append({"rel_path": rel_path, "reason": "file resolves outside the asset root"})
                    continue
                if ext not in allowed_exts:
                    skipped.append({"rel_path": rel_path, "reason": f"extension .{ext} is not valid for kind {kind}"})
                    continue
                if rel_path in rel_paths_seen:
                    continue
                rel_paths_seen.add(rel_path)
                try:
                    stat = source_path.stat()
                    digest = sha256_file(str(source_path))
                except OSError as exc:
                    warnings.append(f"Could not read {rel_path}: {exc}")
                    continue

                parsed = None
                probe_error = None
                if probe:
                    try:
                        assert ffprobe is not None
                        parsed = probe_media(ffprobe, str(source_path), timeout=min(timeout, 60.0))
                    except ScriptError as exc:
                        probe_error = exc.message
                        warnings.append(f"{rel_path}: {exc.message}")

                prev = previous_entries.get(rel_path)
                prev_audio = prev.get("audio") if isinstance(prev, dict) and isinstance(prev.get("audio"), dict) else {}

                entry_id = "asset_" + sha256_text(rel_path)[:12]
                catalog_entry = match_catalog_entry(filename, source_path.stem, folder, catalog_entries, by_filename)

                duration = None
                width = None
                height = None
                fps = None
                has_alpha = ext in ("png", "webp", "svg")
                audio_meta: Optional[Dict[str, Any]] = None

                if parsed is not None:
                    video = parsed.get("video")
                    audio = parsed.get("audio")
                    fmt_duration = parsed["format"].get("duration")
                    if video:
                        width = video.get("width")
                        height = video.get("height")
                        fps = video.get("fps")
                        has_alpha = looks_like_alpha(video, ext)
                        duration = video.get("duration") or fmt_duration or (audio or {}).get("duration")
                    else:
                        duration = fmt_duration or (audio or {}).get("duration")
                    if audio or kind in AUDIO_KINDS:
                        audio_meta = {
                            "channels": (audio or {}).get("channels"),
                            "sample_rate": (audio or {}).get("sample_rate"),
                        }
                elif not probe:
                    # No probing: fall back to catalog suggestions and the previous manifest when the hash is unchanged.
                    if catalog_entry is not None:
                        duration = catalog_entry.get("duration_sec")
                    elif prev and prev.get("sha256") == digest:
                        duration = prev.get("duration_sec")
                        width = prev.get("width")
                        height = prev.get("height")
                        fps = prev.get("fps")
                        has_alpha = bool(prev.get("has_alpha", has_alpha))
                    if kind in AUDIO_KINDS:
                        audio_meta = {"channels": prev_audio.get("channels"), "sample_rate": prev_audio.get("sample_rate")}
                else:
                    # Probe requested but failed: keep the file catalogued with unknown media fields.
                    if catalog_entry is not None:
                        duration = catalog_entry.get("duration_sec")
                    if kind in AUDIO_KINDS:
                        audio_meta = {"channels": None, "sample_rate": None}

                if kind in AUDIO_KINDS:
                    if audio_meta is None:
                        audio_meta = {"channels": None, "sample_rate": None}
                    peak_offset: Optional[float] = None
                    peak_db: Optional[float] = None
                    if peak_detect and ffmpeg and probe:
                        try:
                            peak_offset, peak_db = detect_peak(ffmpeg, str(source_path), timeout=min(timeout, 120.0))
                        except ScriptError as exc:
                            warnings.append(f"{rel_path}: peak detection failed ({exc.message}); using fallback offset")
                    if peak_offset is None:
                        # Fallback: with peak detection disabled the offset is 0.5 x duration (the midpoint);
                        # when detection was attempted but failed, prefer the catalog suggestion or previous value.
                        suggested = catalog_entry.get("peak_offset_sec") if catalog_entry else None
                        if not peak_detect:
                            if duration is not None:
                                peak_offset = round(0.5 * float(duration), 3)
                            elif isinstance(suggested, (int, float)) and suggested >= 0:
                                peak_offset = round(float(suggested), 3)
                        elif isinstance(suggested, (int, float)) and suggested >= 0:
                            peak_offset = round(float(suggested), 3)
                        elif isinstance(prev_audio.get("peak_offset_sec"), (int, float)) and prev is not None and prev.get("sha256") == digest:
                            peak_offset = round(float(prev_audio["peak_offset_sec"]), 3)
                        elif duration is not None:
                            peak_offset = round(0.5 * float(duration), 3)
                    if peak_db is None and isinstance(prev_audio.get("peak_db"), (int, float)) and prev and prev.get("sha256") == digest:
                        peak_db = prev_audio.get("peak_db")
                    audio_meta["peak_offset_sec"] = peak_offset
                    if peak_db is not None:
                        audio_meta["peak_db"] = round(float(peak_db), 2)

                tags: List[str] = []
                if catalog_entry is not None:
                    for tag in catalog_entry.get("tags", []) or []:
                        if isinstance(tag, str) and tag.lower() not in tags:
                            tags.append(tag.lower())
                for token in tokenize(source_path.stem):
                    if token not in tags:
                        tags.append(token)
                tags = tags[:24]

                title = str(catalog_entry.get("title")) if catalog_entry is not None and catalog_entry.get("title") else prettify_title(source_path.stem)
                same_file = prev is not None and prev.get("sha256") == digest
                entry: Dict[str, Any] = {
                    "id": entry_id,
                    "title": title,
                    "rel_path": rel_path,
                    "folder": folder,
                    "kind": kind,
                    "format": ext,
                    "bytes": stat.st_size,
                    "sha256": digest,
                    "duration_sec": rnd(duration, 3),
                    "width": width,
                    "height": height,
                    "fps": fps,
                    "has_alpha": bool(has_alpha),
                    "audio": audio_meta,
                    "tags": tags,
                    "catalog_id": catalog_entry.get("id") if catalog_entry is not None else None,
                    "source": "catalog" if catalog_entry is not None else "local",
                    "added_at": prev.get("added_at") if prev and isinstance(prev.get("added_at"), str) else now,
                    "updated_at": prev.get("updated_at") if same_file and isinstance(prev.get("updated_at"), str) else now,
                }
                if probe_error:
                    entry["probe_error"] = probe_error[:200]
                entries.append(entry)

    counts = empty_counts()
    for entry in entries:
        counts["total"] += 1
        counts["by_kind"][entry["kind"]] = counts["by_kind"].get(entry["kind"], 0) + 1
        counts["by_folder"][entry["folder"]] = counts["by_folder"].get(entry["folder"], 0) + 1
        counts["total_bytes"] += entry["bytes"]
        if isinstance(entry.get("duration_sec"), (int, float)):
            counts["total_duration_sec"] += float(entry["duration_sec"])
    counts["total_duration_sec"] = round(counts["total_duration_sec"], 3)

    matched_catalog_ids = {entry["catalog_id"] for entry in entries if entry.get("catalog_id")}
    missing_catalog_ids = [str(item.get("id")) for item in catalog_entries if str(item.get("id")) not in matched_catalog_ids]
    catalog_summary = None
    if catalog is not None:
        catalog_summary = {
            "catalog_version": str(catalog.get("schema_version", "1.0")),
            "expected_entries": len(catalog_entries),
            "matched_entries": len(catalog_entries) - len(missing_catalog_ids),
            "missing_catalog_ids": missing_catalog_ids,
        }

    manifest: Dict[str, Any] = {
        "schema_version": "2.0",
        "generated_at": now,
        "asset_root": str(root_path),
        "library": "vizpex-asset-library",
        "leaf_folder_count": len(LEAF_FOLDERS),
        "counts": counts,
        "entries": entries,
    }
    if catalog_summary is not None:
        manifest["catalog"] = catalog_summary
    write_json_file(str(manifest_path), manifest)

    # catalog_index.json — per-slot status for quick lookups without loading the full manifest.
    entries_by_catalog: Dict[str, List[str]] = {}
    for entry in entries:
        if entry.get("catalog_id"):
            entries_by_catalog.setdefault(entry["catalog_id"], []).append(entry["rel_path"])
    catalog_index = {
        "schema_version": "1.0",
        "generated_at": now,
        "asset_root": str(root_path),
        "manifest_path": str(manifest_path),
        "counts": counts,
        "catalog": None
        if catalog is None
        else {
            "total": len(catalog_entries),
            "matched": len(entries_by_catalog),
            "missing": len(missing_catalog_ids),
            "slots": [
                {
                    "catalog_id": item.get("id"),
                    "title": item.get("title"),
                    "folder": item.get("folder"),
                    "kind": item.get("kind"),
                    "filename": item.get("filename"),
                    "present": str(item.get("id")) in entries_by_catalog,
                    "rel_paths": entries_by_catalog.get(str(item.get("id")), []),
                }
                for item in catalog_entries
            ],
        },
        "unmatched_catalog_ids": missing_catalog_ids,
        "unmatched_files": [entry["rel_path"] for entry in entries if not entry.get("catalog_id")],
        "skipped_files": skipped,
    }
    catalog_index_path = root_path / "catalog_index.json"
    write_json_file(str(catalog_index_path), catalog_index)

    sfx_entries = [entry for entry in entries if entry["kind"] == "sfx"]
    sfx_with_peak = [entry for entry in sfx_entries if isinstance((entry.get("audio") or {}).get("peak_offset_sec"), (int, float))]
    audio_entries = [entry for entry in entries if entry["kind"] in AUDIO_KINDS]

    return {
        "ok": True,
        "root": str(root_path),
        "manifest_path": str(manifest_path),
        "catalog_index_path": str(catalog_index_path),
        "generated_at": now,
        "probed": probe,
        "peak_detection": bool(peak_detect and probe),
        "counts": counts,
        "leaf_folder_count": len(LEAF_FOLDERS),
        "content_leaves_scanned": len(CONTENT_LEAF_FOLDERS),
        "leaves_with_files": sorted({entry["folder"] for entry in entries}),
        "catalog": catalog_summary,
        "sfx_peak_coverage": {"sfx_total": len(sfx_entries), "sfx_with_peak_offset": len(sfx_with_peak)},
        "audio_assets": len(audio_entries),
        "unmatched_files": len([entry for entry in entries if not entry.get("catalog_id")]),
        "skipped_files": len(skipped),
        "warnings": warnings,
        "duration_ms": int((time.time() - started) * 1000),
    }


def sha256_text(text: str) -> str:
    import hashlib

    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest media into assets_manifest.json v2.0 and catalog_index.json.")
    parser.add_argument("--root", default=None, help="Asset root (default: VIZPEX_ASSET_ROOT or ~/VizpexAssets).")
    parser.add_argument("--catalog", default=str(SCRIPT_DIR.parent / "assets-schema" / "catalog.json"), help="Starter catalog JSON.")
    parser.add_argument("--ffmpeg", default=None, help="FFmpeg executable.")
    parser.add_argument("--ffprobe", default=None, help="ffprobe executable.")
    parser.add_argument("--no-probe", action="store_true", help="Skip ffprobe metadata probing.")
    parser.add_argument("--no-peak-detect", action="store_true", help="Skip waveform peak detection for SFX/music.")
    parser.add_argument("--timeout", type=float, default=120.0, help="Per-file probe timeout in seconds.")
    parser.add_argument("--json", action="store_true", help="Print a JSON report (always JSON for the server helper contract).")
    args = parser.parse_args()

    root = args.root or os.environ.get("VIZPEX_ASSET_ROOT", "").strip() or os.path.join(os.path.expanduser("~"), "VizpexAssets")
    probe = not args.no_probe
    peak_detect = not args.no_peak_detect
    ffmpeg: Optional[str] = None
    ffprobe: Optional[str] = None
    try:
        if probe:
            ffprobe = find_binary(args.ffprobe, "VIZPEX_FFPROBE", ["ffprobe"])
            if not ffprobe:
                raise ScriptError("FFPROBE_NOT_FOUND", "ffprobe was not found. Install FFmpeg or use --no-probe.")
            ffmpeg = find_binary(args.ffmpeg, "VIZPEX_FFMPEG", ["ffmpeg"])
            if peak_detect and not ffmpeg:
                raise ScriptError("FFMPEG_NOT_FOUND", "ffmpeg was not found. Install FFmpeg or use --no-peak-detect.")
        catalog_path: Optional[str] = args.catalog
        if catalog_path and not os.path.isfile(os.path.expanduser(catalog_path)):
            catalog_path = None
        report = ingest(
            root=root,
            catalog_path=catalog_path,
            ffmpeg=ffmpeg,
            ffprobe=ffprobe,
            probe=probe,
            peak_detect=peak_detect,
            timeout=args.timeout,
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)

    emit(report, 0)


if __name__ == "__main__":
    main()
