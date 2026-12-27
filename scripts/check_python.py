#!/usr/bin/env python3
"""Verify the Python helper stack for Vizpex MCP Server.

Checks:
  * Python version >= 3.9
  * Every bundled helper script exists and compiles (syntax check)
  * ffmpeg / ffprobe availability and version
  * Optional libraries used by individual helpers (numpy, Pillow, OpenCV,
    faster-whisper, rembg, PySceneDetect) — reported, and required only with --strict

Usage:
  python3 scripts/check_python.py [--json] [--strict] [--ffmpeg PATH] [--ffprobe PATH]
"""

from __future__ import annotations

import argparse
import importlib
import os
import py_compile
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import emit, find_binary, run_version  # noqa: E402

REQUIRED_SCRIPTS = [
    "setup_folders.py",
    "ingest_and_index.py",
    "fetch_assets_cli.py",
    "deep_ref_analyze.py",
    "match_color.py",
    "cutout_subject.py",
    "make_diff_sheet.py",
    "transcribe_media.py",
    "_vizpex_common.py",
]

OPTIONAL_MODULES: List[Dict[str, str]] = [
    {"module": "numpy", "used_by": "deep_ref_analyze.py, make_diff_sheet.py, match_color.py, cutout_subject.py"},
    {"module": "PIL", "package": "Pillow", "used_by": "make_diff_sheet.py (diff sheets), match_color.py, cutout_subject.py"},
    {"module": "cv2", "package": "opencv-python-headless", "used_by": "deep_ref_analyze.py (optional palette/motion hints)"},
    {"module": "faster_whisper", "package": "faster-whisper", "used_by": "transcribe_media.py, deep_ref_analyze.py --transcribe"},
    {"module": "rembg", "package": "rembg", "used_by": "cutout_subject.py"},
    {"module": "scenedetect", "package": "scenedetect", "used_by": "deep_ref_analyze.py (FFmpeg scene detection is the fallback)"},
]


def module_version(module_name: str) -> str | None:
    try:
        module = importlib.import_module(module_name)
    except Exception:
        return None
    for attr in ("__version__", "version"):
        value = getattr(module, attr, None)
        if isinstance(value, str) and value:
            return value
    return "installed"


def main() -> None:
    parser = argparse.ArgumentParser(description="Check the Vizpex Python helper stack.")
    parser.add_argument("--json", action="store_true", help="Print a single JSON report.")
    parser.add_argument("--strict", action="store_true", help="Fail when optional libraries are missing.")
    parser.add_argument("--ffmpeg", default=None, help="FFmpeg executable path.")
    parser.add_argument("--ffprobe", default=None, help="ffprobe executable path.")
    args = parser.parse_args()

    failures: List[str] = []
    warnings: List[str] = []

    py_ok = sys.version_info >= (3, 9)
    if not py_ok:
        failures.append(f"Python 3.9+ is required (found {sys.version.split()[0]}).")

    scripts: List[Dict[str, Any]] = []
    compile_dir = tempfile.mkdtemp(prefix="vizpex-pycheck-")
    for name in REQUIRED_SCRIPTS:
        path = SCRIPT_DIR / name
        entry: Dict[str, Any] = {"name": name, "exists": path.is_file(), "compiles": False, "error": None}
        if not path.is_file():
            failures.append(f"Missing script: scripts/{name}")
        else:
            try:
                py_compile.compile(str(path), cfile=os.path.join(compile_dir, name + "c"), doraise=True)
                entry["compiles"] = True
            except py_compile.PyCompileError as exc:
                entry["error"] = str(exc)
                failures.append(f"scripts/{name} failed to compile: {exc}")
        scripts.append(entry)

    tools: Dict[str, Any] = {}
    for label, explicit, env_var, candidates in (
        ("ffmpeg", args.ffmpeg, "VIZPEX_FFMPEG", ["ffmpeg"]),
        ("ffprobe", args.ffprobe, "VIZPEX_FFPROBE", ["ffprobe"]),
    ):
        try:
            found = find_binary(explicit, env_var, candidates)
        except Exception as exc:  # ScriptError when an explicit path is missing
            found = None
            failures.append(f"{label}: {exc}")
        version = run_version(found) if found else None
        tools[label] = {"available": bool(found), "path": found, "version": version}
        if not found and not any(item.startswith(f"{label}:") for item in failures):
            failures.append(f"{label} not found on PATH. Install FFmpeg or set {env_var}.")

    optional: List[Dict[str, Any]] = []
    for item in OPTIONAL_MODULES:
        version = module_version(item["module"])
        present = version is not None
        optional.append(
            {
                "module": item["module"],
                "package": item.get("package", item["module"]),
                "installed": present,
                "version": version,
                "used_by": item["used_by"],
            }
        )
        if not present:
            msg = f"Optional module '{item['module']}' (pip install {item.get('package', item['module'])}) is not installed; {item['used_by']} will report reduced capabilities."
            warnings.append(msg)
            if args.strict:
                failures.append(msg)

    ok = len(failures) == 0
    report: Dict[str, Any] = {
        "ok": ok,
        "python": {"version": sys.version.split()[0], "executable": sys.executable, "min_supported": "3.9", "version_ok": py_ok},
        "scripts": scripts,
        "scripts_ok": all(s["exists"] and s["compiles"] for s in scripts),
        "tools": tools,
        "optional": optional,
        "failures": failures,
        "warnings": warnings,
        "strict": args.strict,
        "next": "pip install -r scripts/requirements.txt" if not all(o["installed"] for o in optional) else "All helper dependencies are installed.",
    }

    if args.json:
        emit(report, 0 if ok else 1)

    lines = [
        f"Vizpex Python check — {'PASS' if ok else 'FAIL'}",
        f"  Python     : {report['python']['version']} ({sys.executable})",
        f"  Scripts    : {sum(1 for s in scripts if s['exists'] and s['compiles'])}/{len(scripts)} present and compiling",
        f"  FFmpeg     : {'ok' if tools['ffmpeg']['available'] else 'MISSING'} — {tools['ffmpeg']['version'] or tools['ffmpeg']['path'] or 'n/a'}",
        f"  ffprobe    : {'ok' if tools['ffprobe']['available'] else 'MISSING'} — {tools['ffprobe']['version'] or tools['ffprobe']['path'] or 'n/a'}",
        "  Optional libraries:",
    ]
    for entry in optional:
        state = f"ok ({entry['version']})" if entry["installed"] else "not installed"
        lines.append(f"    - {entry['package']:<24} {state}")
    if failures:
        lines.append("  Failures:")
        for item in failures:
            lines.append(f"    - {item}")
    if warnings and not args.strict:
        lines.append(f"  Warnings   : {len(warnings)} (run with --strict to treat missing optional libraries as failures)")
    sys.stdout.write("\n".join(lines) + "\n")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
