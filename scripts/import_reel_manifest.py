#!/usr/bin/env python3
"""Convert a Reel Studio manifest to a conservative Vizpex inventory.

The output is created exclusively; media and the source manifest are not changed.
This is an inventory, not a license, duration, codec or placement verification.
"""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

KINDS = {
    "broll": "broll", "fonts": "font", "icons": "graphic",
    "lottie": "graphic", "luts": "lut", "music": "music",
    "overlays": "overlay", "photos": "texture", "sfx": "sfx",
    "mogrts": "mogrt",
}
MAX_FILE_BYTES = 1024 * 1024 * 1024


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def convert(root, source):
    root = root.resolve(strict=True)
    with source.open("r", encoding="utf-8") as stream:
        rows = json.load(stream)
    if not isinstance(rows, list) or len(rows) > 10000:
        raise ValueError("Source must be an array containing at most 10000 entries")
    now = datetime.now(timezone.utc).isoformat()
    entries = []
    skipped = {}
    ids, paths = set(), set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Each source entry must be an object")
        kind = KINDS.get(row.get("category"))
        if not kind:
            skipped["unsupported_category"] = skipped.get("unsupported_category", 0) + 1
            continue
        entry_id, rel = row.get("id"), row.get("path")
        if not isinstance(entry_id, str) or not entry_id.strip() or not isinstance(rel, str):
            raise ValueError("Every supported entry needs a nonempty id and relative path")
        rel = rel.replace("\\", "/")
        parts = rel.split("/")
        if len(parts) < 2 or rel.startswith("/") or any(part in ("", ".", "..") for part in parts) or "\0" in rel or ":" in parts[0]:
            raise ValueError("Unsafe source path")
        if entry_id in ids or rel in paths:
            raise ValueError("Duplicate source id or path")
        target = root.joinpath(*parts)
        resolved = target.resolve(strict=True)
        if not resolved.is_relative_to(root) or not resolved.is_file() or target.is_symlink():
            raise ValueError("Source file is not a regular file within the root")
        size = resolved.stat().st_size
        if size > MAX_FILE_BYTES:
            raise ValueError("Source file exceeds the 1 GiB verification limit")
        tags = row.get("tags", [])
        tags = [tag for tag in tags if isinstance(tag, str)] if isinstance(tags, list) else []
        entries.append({
            "id": entry_id, "title": entry_id, "rel_path": rel,
            "folder": "/".join(parts[:-1]), "kind": kind,
            "format": resolved.suffix.lower().lstrip("."), "bytes": size,
            "sha256": digest_file(resolved), "duration_sec": None,
            "width": None, "height": None, "fps": None, "has_alpha": None,
            "audio": None, "tags": tags, "catalog_id": None,
            "source": str(row.get("source") or "reel-studio-manifest"),
            "added_at": now, "updated_at": now,
        })
        ids.add(entry_id)
        paths.add(rel)
    by_kind, by_folder = {}, {}
    for entry in entries:
        by_kind[entry["kind"]] = by_kind.get(entry["kind"], 0) + 1
        by_folder[entry["folder"]] = by_folder.get(entry["folder"], 0) + 1
    return {
        "schema_version": "2.0", "generated_at": now, "asset_root": str(root),
        "library": "reel-studio-import", "leaf_folder_count": 30,
        "counts": {"total": len(entries), "by_kind": by_kind, "by_folder": by_folder,
                   "total_bytes": sum(entry["bytes"] for entry in entries), "total_duration_sec": 0},
        "entries": entries,
    }, skipped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, help="Workspace containing the source paths")
    parser.add_argument("--source", required=True, help="Existing Reel Studio manifest JSON")
    args = parser.parse_args()
    root = Path(args.root).resolve(strict=True)
    result, skipped = convert(root, Path(args.source))
    output = root / "assets_manifest.json"
    # Exclusive creation protects any prior manifest.
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps({"ok": True, "manifest_path": str(output),
                      "indexed": len(result["entries"]), "skipped": skipped,
                      "warning": "Metadata is unprobed; timeline placement is not verified."}))


if __name__ == "__main__":
    main()
