#!/usr/bin/env python3
"""Scaffold the canonical 30-leaf Vizpex asset library.

Creates the 12 top-level category folders and 30 leaf folders under the asset
root (default ~/VizpexAssets), and writes an empty assets_manifest.json v2.0
when no manifest exists yet. Idempotent: existing folders and files are never
modified or deleted.

Usage:
  python3 scripts/setup_folders.py [--root DIR] [--dry-run] [--no-manifest] [--json]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import emit, fail, write_json_file  # noqa: E402

# Keep in sync with src/assets/schema.ts (asserted by tests).
TOP_FOLDERS = [
    "01_BRoll",
    "02_SFX",
    "03_Music",
    "04_MOGRTs",
    "05_Overlays",
    "06_LUTs",
    "07_Graphics_Icons",
    "08_Textures_Paper",
    "09_Fonts",
    "10_Rendered_Alpha_VFX",
    "11_Premiere_FX_Templates",
    "99_Normalized_Cache",
]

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

FOLDER_LABELS = {
    "01_BRoll": "B-roll footage (people, city, nature, tech)",
    "02_SFX": "Sound effects (transitions, impacts, whooshes, UI clicks, ambience)",
    "03_Music": "Music beds (trending beats, cinematic, lo-fi vlog)",
    "04_MOGRTs": "Motion graphics templates (titles, social overlays, subscribe CTAs)",
    "05_Overlays": "Footage overlays (film grain, light leaks, dust and scratches)",
    "06_LUTs": "Color lookup tables (cinematic, social pop)",
    "07_Graphics_Icons": "Vector graphics and icons (arrows, stickers, badges, social UI)",
    "08_Textures_Paper": "Paper and analog textures (paper grain, torn edges)",
    "09_Fonts": "Licensed font packs for titles and captions",
    "10_Rendered_Alpha_VFX": "Pre-rendered alpha-channel VFX (smoke, fire, particles, glow)",
    "11_Premiere_FX_Templates": "NLE effect and transition template packs",
    "99_Normalized_Cache": "Derived normalized proxies and transcodes (generated, safe to delete)",
}

CONTENT_LEAF_FOLDERS = [leaf for leaf in LEAF_FOLDERS if leaf != "99_Normalized_Cache"]

MANIFEST_FILENAME = "assets_manifest.json"


def empty_manifest(asset_root: str) -> Dict[str, Any]:
    return {
        "schema_version": "2.0",
        "generated_at": None,
        "asset_root": asset_root,
        "library": "vizpex-asset-library",
        "leaf_folder_count": len(LEAF_FOLDERS),
        "counts": {"total": 0, "by_kind": {}, "by_folder": {}, "total_bytes": 0, "total_duration_sec": 0},
        "entries": [],
    }


def default_root() -> str:
    env_root = os.environ.get("VIZPEX_ASSET_ROOT", "").strip()
    if env_root:
        return os.path.abspath(os.path.expanduser(env_root))
    return os.path.join(os.path.expanduser("~"), "VizpexAssets")


def scaffold(root: str, dry_run: bool = False, write_manifest: bool = True) -> Dict[str, Any]:
    root_path = Path(os.path.abspath(os.path.expanduser(root)))
    created: List[str] = []
    existing: List[str] = []
    planned: List[str] = []

    targets: List[str] = list(TOP_FOLDERS) + list(CONTENT_LEAF_FOLDERS)
    # TOP_FOLDERS includes 99_Normalized_Cache which is also a leaf; dedupe while preserving order.
    seen = set()
    ordered: List[str] = []
    for rel in targets:
        if rel not in seen:
            seen.add(rel)
            ordered.append(rel)

    for rel in ordered:
        target = root_path / rel
        if target.is_dir():
            existing.append(rel)
        elif dry_run:
            planned.append(rel)
        else:
            target.mkdir(parents=True, exist_ok=True)
            created.append(rel)

    # A stray file where a folder should be is a hard error rather than silently ignored.
    for rel in ordered:
        target = root_path / rel
        if target.exists() and not target.is_dir():
            raise FileExistsError(f"A file exists where the folder '{rel}' should be: {target}")

    manifest_path = root_path / MANIFEST_FILENAME
    manifest_created = False
    manifest_would_create = False
    if write_manifest and not manifest_path.exists():
        if dry_run:
            manifest_would_create = True
        else:
            root_path.mkdir(parents=True, exist_ok=True)
            write_json_file(str(manifest_path), empty_manifest(str(root_path)))
            manifest_created = True

    leaf_present = [leaf for leaf in LEAF_FOLDERS if (root_path / leaf).is_dir()]
    missing_leaves_after = [leaf for leaf in LEAF_FOLDERS if not (root_path / leaf).is_dir() and leaf not in planned]
    return {
        "ok": True,
        "root": str(root_path),
        "dry_run": dry_run,
        "created": created,
        "would_create": planned,
        "existing": existing,
        "created_count": len(created),
        "existing_count": len(existing),
        "top_folders": len(TOP_FOLDERS),
        "leaf_folders": len(LEAF_FOLDERS),
        "content_leaf_folders": len(CONTENT_LEAF_FOLDERS),
        "leaf_folders_present": len(leaf_present),
        "missing_leaf_folders_after": missing_leaves_after,
        "complete": len(missing_leaves_after) == 0,
        "manifest_path": str(manifest_path),
        "manifest_created": manifest_created,
        "manifest_would_create": manifest_would_create,
        "labels": FOLDER_LABELS,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Scaffold the canonical 30-leaf Vizpex asset library.")
    parser.add_argument("--root", default=None, help="Asset root directory (default: VIZPEX_ASSET_ROOT or ~/VizpexAssets).")
    parser.add_argument("--dry-run", action="store_true", help="Report what would be created without touching disk.")
    parser.add_argument("--no-manifest", action="store_true", help="Do not create an empty assets_manifest.json.")
    parser.add_argument("--json", action="store_true", help="Print a JSON report.")
    args = parser.parse_args()

    root = args.root or default_root()
    try:
        result = scaffold(root, dry_run=args.dry_run, write_manifest=not args.no_manifest)
    except FileExistsError as exc:
        fail("PATH_CONFLICT", str(exc))
    except OSError as exc:
        fail("FILESYSTEM_ERROR", f"Could not scaffold the asset library at {root}: {exc}")

    if args.json:
        emit(result, 0)
    lines = [
        f"Vizpex asset library at {result['root']}" + (" (dry run)" if result["dry_run"] else ""),
        f"  Created folders : {result['created_count']} (planned {len(result['would_create'])}, existing {result['existing_count']})",
        f"  Leaf folders    : {result['leaf_folders_present']}/{result['leaf_folders']} present",
        f"  Manifest        : {result['manifest_path']} ({'created' if result['manifest_created'] else 'would create' if result['manifest_would_create'] else 'exists'})",
        "  Next            : drop licensed media into the leaf folders, then run scripts/ingest_and_index.py --root <dir>",
    ]
    sys.stdout.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
