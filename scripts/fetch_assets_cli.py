#!/usr/bin/env python3
"""Optional env-gated stock asset fetcher for the Vizpex asset library.

Every core Vizpex workflow is local and offline. This helper is only used when
the user has explicitly configured a provider API key and asked to fetch stock
media. Supported providers:

  pexels     PEXELS_API_KEY     stock videos
  pixabay    PIXABAY_API_KEY    stock videos or photos
  freesound  FREESOUND_API_KEY  sound effects (preview-quality MP3)
  unsplash   UNSPLASH_ACCESS_KEY stock photos

Downloaded files are written into the canonical leaf folders, and (unless
--no-reingest) assets_manifest.json is rebuilt with ingest_and_index.py.

Usage:
  python3 scripts/fetch_assets_cli.py --provider pexels --query "city night"
      --count 3 --root ~/VizpexAssets [--kind broll] [--folder 01_BRoll/broll_city]
      [--min-duration 4] [--orientation portrait] [--no-reingest] [--json]

Standard library only (urllib + json).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import ScriptError, emit, fail, find_binary, rnd, sanitize_slug  # noqa: E402
from ingest_and_index import CONTENT_LEAF_FOLDERS, ingest, kind_for_folder  # noqa: E402

USER_AGENT = "vizpex-mcp-server/1.0 (+https://www.npmjs.com/package/@vizpex/mcp-server)"
PROVIDER_ENV = {
    "pexels": "PEXELS_API_KEY",
    "pixabay": "PIXABAY_API_KEY",
    "freesound": "FREESOUND_API_KEY",
    "unsplash": "UNSPLASH_ACCESS_KEY",
}
DEFAULT_KIND = {"pexels": "broll", "pixabay": "broll", "freesound": "sfx", "unsplash": "texture"}
DEFAULT_FOLDER_BY_KIND = {
    "broll": "01_BRoll/broll_city",
    "sfx": "02_SFX/whooshes",
    "music": "03_Music/trending_beats",
    "texture": "08_Textures_Paper/paper_grain",
}
ALLOWED_KINDS = ("broll", "sfx", "music", "texture")
PHOTO_KINDS = ("texture", "graphic")


class ProviderError(Exception):
    def __init__(self, message: str, code: str = "PROVIDER_ERROR") -> None:
        super().__init__(message)
        self.code = code


def http_json(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 30.0) -> Any:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = response.read()
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise ProviderError(f"HTTP {exc.code} from {urllib.parse.urlparse(url).netloc}: {body or exc.reason}", code=f"HTTP_{exc.code}")
    except urllib.error.URLError as exc:
        raise ProviderError(f"Network error contacting {urllib.parse.urlparse(url).netloc}: {exc.reason}", code="NETWORK_ERROR")
    except TimeoutError:
        raise ProviderError(f"Timed out contacting {urllib.parse.urlparse(url).netloc}.")
    try:
        return json.loads(payload.decode("utf-8", errors="replace"))
    except ValueError:
        raise ProviderError("Provider returned a non-JSON response.")


def http_download(url: str, dest: Path, headers: Optional[Dict[str, str]] = None, timeout: float = 180.0) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    tmp_path = dest.with_name(dest.name + f".part-{os.getpid()}")
    total = 0
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response, open(tmp_path, "wb") as handle:
            while True:
                chunk = response.read(256 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                total += len(chunk)
        os.replace(tmp_path, dest)
    except urllib.error.HTTPError as exc:
        raise ProviderError(f"Download failed with HTTP {exc.code}.", code=f"HTTP_{exc.code}")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ProviderError(f"Download failed: {exc}", code="DOWNLOAD_FAILED")
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
    if total <= 0:
        raise ProviderError("Downloaded file was empty.", code="DOWNLOAD_EMPTY")
    return total


def orientation_for_pexels(orientation: Optional[str]) -> Optional[str]:
    return orientation if orientation in ("landscape", "portrait", "square") else None


def orientation_for_pixabay(orientation: Optional[str]) -> Optional[str]:
    return {"landscape": "horizontal", "portrait": "vertical"}.get(orientation or "")


def orientation_for_unsplash(orientation: Optional[str]) -> Optional[str]:
    return {"landscape": "landscape", "portrait": "portrait", "square": "squarish"}.get(orientation or "")


def target_width(orientation: Optional[str]) -> int:
    if orientation == "portrait":
        return 1080
    if orientation == "square":
        return 1080
    return 1920


def pick_pexels_file(video_files: List[Dict[str, Any]], orientation: Optional[str]) -> Optional[Dict[str, Any]]:
    candidates = []
    for item in video_files or []:
        link = item.get("link")
        file_type = str(item.get("file_type", "video/mp4"))
        width = item.get("width") or 0
        height = item.get("height") or 0
        if not link or "mp4" not in file_type:
            continue
        if orientation == "portrait" and width > height:
            continue
        if orientation == "landscape" and height > width:
            continue
        if orientation == "square" and abs(width - height) > max(width, height) * 0.25:
            continue
        candidates.append(item)
    if not candidates:
        candidates = [item for item in (video_files or []) if item.get("link") and "mp4" in str(item.get("file_type", "video/mp4"))]
    if not candidates:
        return None
    target = target_width(orientation)
    # Prefer the smallest file that is still >= target width; otherwise the closest below target.
    above = [item for item in candidates if (item.get("width") or 0) >= target and (item.get("width") or 0) <= target * 1.4]
    if above:
        return min(above, key=lambda item: item.get("width") or 0)
    return min(candidates, key=lambda item: abs((item.get("width") or 0) - target))


def search_pexels(query: str, count: int, key: str, orientation: Optional[str], min_duration: Optional[float]) -> List[Dict[str, Any]]:
    params: Dict[str, str] = {"query": query, "per_page": str(min(80, max(count * 3, 10)))}
    mapped = orientation_for_pexels(orientation)
    if mapped:
        params["orientation"] = mapped
    data = http_json(f"https://api.pexels.com/videos/search?{urllib.parse.urlencode(params)}", headers={"Authorization": key})
    results: List[Dict[str, Any]] = []
    for video in data.get("videos", []) or []:
        duration = video.get("duration")
        if min_duration is not None and isinstance(duration, (int, float)) and duration + 0.01 < min_duration:
            continue
        chosen = pick_pexels_file(video.get("video_files") or [], orientation)
        if not chosen:
            continue
        results.append(
            {
                "provider_id": str(video.get("id")),
                "title": f"Pexels video {video.get('id')}",
                "download_url": chosen["link"],
                "ext": "mp4",
                "duration_sec": rnd(duration, 1),
                "width": chosen.get("width"),
                "height": chosen.get("height"),
                "source_url": video.get("url"),
                "author": (video.get("user") or {}).get("name"),
                "license": "Pexels License (free for commercial use, no attribution required)",
                "headers": {},
            }
        )
    return results[:count]


def search_pixabay(query: str, count: int, key: str, kind: str, orientation: Optional[str], min_duration: Optional[float]) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    if kind in PHOTO_KINDS:
        params = {"key": key, "q": query, "image_type": "photo", "per_page": str(min(200, max(count * 3, 10))), "safesearch": "true"}
        mapped = orientation_for_pixabay(orientation)
        if mapped:
            params["orientation"] = mapped
        data = http_json(f"https://pixabay.com/api/?{urllib.parse.urlencode(params)}")
        for hit in data.get("hits", []) or []:
            url = hit.get("largeImageURL") or hit.get("webformatURL")
            if not url:
                continue
            results.append(
                {
                    "provider_id": str(hit.get("id")),
                    "title": f"Pixabay photo {hit.get('id')}",
                    "download_url": url,
                    "ext": "jpg",
                    "duration_sec": None,
                    "width": hit.get("imageWidth"),
                    "height": hit.get("imageHeight"),
                    "source_url": hit.get("pageURL"),
                    "author": hit.get("user"),
                    "license": "Pixabay Content License",
                    "headers": {},
                }
            )
        return results[:count]
    params = {"key": key, "q": query, "per_page": str(min(200, max(count * 3, 10))), "safesearch": "true"}
    mapped = orientation_for_pixabay(orientation)
    if mapped:
        params["orientation"] = mapped
    data = http_json(f"https://pixabay.com/api/videos/?{urllib.parse.urlencode(params)}")
    for hit in data.get("hits", []) or []:
        duration = hit.get("duration")
        if min_duration is not None and isinstance(duration, (int, float)) and duration + 0.01 < min_duration:
            continue
        videos = hit.get("videos") or {}
        chosen = videos.get("large") or videos.get("medium") or videos.get("small")
        if not chosen or not chosen.get("url"):
            continue
        results.append(
            {
                "provider_id": str(hit.get("id")),
                "title": f"Pixabay video {hit.get('id')}",
                "download_url": chosen["url"],
                "ext": "mp4",
                "duration_sec": rnd(duration, 1),
                "width": chosen.get("width"),
                "height": chosen.get("height"),
                "source_url": hit.get("pageURL"),
                "author": hit.get("user"),
                "license": "Pixabay Content License",
                "headers": {},
            }
        )
    return results[:count]


def search_unsplash(query: str, count: int, key: str, orientation: Optional[str]) -> List[Dict[str, Any]]:
    params: Dict[str, str] = {"query": query, "per_page": str(min(30, max(count * 3, 10)))}
    mapped = orientation_for_unsplash(orientation)
    if mapped:
        params["orientation"] = mapped
    headers = {"Authorization": f"Client-ID {key}", "Accept-Version": "v1"}
    data = http_json(f"https://api.unsplash.com/search/photos?{urllib.parse.urlencode(params)}", headers=headers)
    results: List[Dict[str, Any]] = []
    for photo in data.get("results", []) or []:
        urls = photo.get("urls") or {}
        url = urls.get("full") or urls.get("regular") or urls.get("small")
        if not url:
            continue
        results.append(
            {
                "provider_id": str(photo.get("id")),
                "title": (photo.get("alt_description") or photo.get("description") or f"Unsplash photo {photo.get('id')}").strip()[:120],
                "download_url": url,
                "ext": "jpg",
                "duration_sec": None,
                "width": photo.get("width"),
                "height": photo.get("height"),
                "source_url": (photo.get("links") or {}).get("html") or f"https://unsplash.com/photos/{photo.get('id')}",
                "author": (photo.get("user") or {}).get("name"),
                "license": "Unsplash License (free to use; attribution appreciated)",
                "headers": {},
            }
        )
    return results[:count]


def search_freesound(query: str, count: int, key: str, min_duration: Optional[float]) -> List[Dict[str, Any]]:
    params = {
        "query": query,
        "token": key,
        "fields": "id,name,description,previews,duration,license,username,url",
        "page_size": str(min(150, max(count * 3, 10))),
        "sort": "score",
    }
    data = http_json(f"https://freesound.org/apiv2/search/text/?{urllib.parse.urlencode(params)}")
    results: List[Dict[str, Any]] = []
    for sound in data.get("results", []) or []:
        duration = sound.get("duration")
        if min_duration is not None and isinstance(duration, (int, float)) and duration + 0.01 < min_duration:
            continue
        previews = sound.get("previews") or {}
        url = previews.get("preview-hq-mp3") or previews.get("preview-lq-mp3")
        if not url:
            continue
        results.append(
            {
                "provider_id": str(sound.get("id")),
                "title": str(sound.get("name") or f"Freesound {sound.get('id')}")[:120],
                "download_url": url,
                "ext": "mp3",
                "duration_sec": rnd(duration, 1),
                "width": None,
                "height": None,
                "source_url": sound.get("url") or f"https://freesound.org/s/{sound.get('id')}/",
                "author": sound.get("username"),
                "license": str(sound.get("license") or "See Freesound sound page"),
                "headers": {},
            }
        )
    return results[:count]


def unique_destination(folder_path: Path, base_name: str, ext: str) -> Path:
    candidate = folder_path / f"{base_name}.{ext}"
    counter = 2
    while candidate.exists():
        candidate = folder_path / f"{base_name}_{counter}.{ext}"
        counter += 1
    return candidate


def fetch_and_store(args: argparse.Namespace) -> Dict[str, Any]:
    provider = args.provider
    env_name = PROVIDER_ENV[provider]
    key = os.environ.get(env_name, "").strip()
    if not key:
        raise ScriptError(
            "PROVIDER_NOT_CONFIGURED",
            f"The {provider} provider is not configured. Set {env_name} in the server environment to enable it. Offline workflows work without any provider.",
            {"provider": provider, "env_var": env_name},
        )
    if args.count < 1 or args.count > 20:
        raise ScriptError("INVALID_ARGUMENTS", "--count must be between 1 and 20.")
    if not args.query.strip():
        raise ScriptError("INVALID_ARGUMENTS", "--query must not be empty.")

    root = Path(os.path.abspath(os.path.expanduser(args.root or os.environ.get("VIZPEX_ASSET_ROOT", "").strip() or os.path.join(os.path.expanduser("~"), "VizpexAssets"))))
    folder = args.folder
    kind = args.kind or DEFAULT_KIND[provider]
    if folder:
        if folder not in CONTENT_LEAF_FOLDERS:
            raise ScriptError("INVALID_FOLDER", f"'{folder}' is not a content leaf folder. Use one of the 29 content leaf folders (99_Normalized_Cache is never catalogued).")
        folder_kind = kind_for_folder(folder)
        if args.kind and args.kind != folder_kind:
            raise ScriptError("FOLDER_KIND_MISMATCH", f"Folder '{folder}' holds kind '{folder_kind}', which conflicts with --kind {args.kind}.")
        kind = folder_kind
    else:
        folder = DEFAULT_FOLDER_BY_KIND[kind]
    if kind not in ALLOWED_KINDS:
        raise ScriptError("INVALID_ARGUMENTS", f"Unsupported kind '{kind}'. Allowed: {', '.join(ALLOWED_KINDS)}.")
    folder_path = root / folder
    folder_path.mkdir(parents=True, exist_ok=True)

    try:
        if provider == "pexels":
            candidates = search_pexels(args.query, args.count, key, args.orientation, args.min_duration)
        elif provider == "pixabay":
            candidates = search_pixabay(args.query, args.count, key, kind, args.orientation, args.min_duration)
        elif provider == "unsplash":
            candidates = search_unsplash(args.query, args.count, key, args.orientation)
        else:
            candidates = search_freesound(args.query, args.count, key, args.min_duration)
    except ProviderError as exc:
        raise ScriptError(exc.code, str(exc), {"provider": provider})

    if not candidates:
        raise ScriptError("NO_RESULTS", f"No {provider} results matched \"{args.query}\" with the requested filters.", {"provider": provider, "query": args.query})

    downloaded: List[Dict[str, Any]] = []
    failed: List[Dict[str, str]] = []
    slug = sanitize_slug(args.query, 32)
    for index, item in enumerate(candidates[: args.count], start=1):
        base_name = f"{provider}_{slug}_{index:02d}"
        destination = unique_destination(folder_path, base_name, item["ext"])
        try:
            size = http_download(item["download_url"], destination, headers=item.get("headers"))
        except ProviderError as exc:
            failed.append({"title": item.get("title", ""), "source_url": item.get("source_url") or "", "reason": str(exc)})
            continue
        rel_path = destination.relative_to(root).as_posix()
        downloaded.append(
            {
                "file": str(destination),
                "rel_path": rel_path,
                "folder": folder,
                "kind": kind,
                "title": item.get("title"),
                "provider": provider,
                "provider_id": item.get("provider_id"),
                "source_url": item.get("source_url"),
                "author": item.get("author"),
                "license": item.get("license"),
                "width": item.get("width"),
                "height": item.get("height"),
                "duration_sec": item.get("duration_sec"),
                "bytes": size,
            }
        )

    if not downloaded:
        raise ScriptError("FETCH_FAILED", f"All {provider} downloads failed.", {"failures": failed[:5]})

    reingested = False
    manifest_summary: Optional[Dict[str, Any]] = None
    reingest_error: Optional[str] = None
    if not args.no_reingest:
        try:
            ffmpeg = find_binary(args.ffmpeg, "VIZPEX_FFMPEG", ["ffmpeg"])
            ffprobe = find_binary(args.ffprobe, "VIZPEX_FFPROBE", ["ffprobe"])
            catalog_path = SCRIPT_DIR.parent / "assets-schema" / "catalog.json"
            report = ingest(
                root=str(root),
                catalog_path=str(catalog_path) if catalog_path.is_file() else None,
                ffmpeg=ffmpeg,
                ffprobe=ffprobe,
                probe=bool(ffprobe),
                peak_detect=bool(ffmpeg and ffprobe),
            )
            reingested = True
            manifest_summary = {
                "manifest_path": report["manifest_path"],
                "counts": report["counts"],
                "catalog_matched": (report.get("catalog") or {}).get("matched_entries"),
            }
        except (ScriptError, ProviderError) as exc:
            reingest_error = str(exc)

    return {
        "ok": True,
        "provider": provider,
        "query": args.query,
        "count_requested": args.count,
        "downloaded_count": len(downloaded),
        "downloaded": downloaded,
        "failed": failed,
        "folder": folder,
        "kind": kind,
        "root": str(root),
        "reingested": reingested,
        "manifest": manifest_summary,
        **({"reingest_error": reingest_error} if reingest_error else {}),
        "license_note": "Stock items remain subject to their provider licence and attribution terms. Review each item's source_url and license before publishing.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch optional stock assets from an env-gated provider into the Vizpex asset library.")
    parser.add_argument("--provider", required=True, choices=["pexels", "pixabay", "freesound", "unsplash"])
    parser.add_argument("--query", required=True)
    parser.add_argument("--count", type=int, default=3)
    parser.add_argument("--root", default=None)
    parser.add_argument("--kind", default=None, choices=list(ALLOWED_KINDS))
    parser.add_argument("--folder", default=None)
    parser.add_argument("--min-duration", type=float, default=None, dest="min_duration")
    parser.add_argument("--orientation", default=None, choices=["landscape", "portrait", "square"])
    parser.add_argument("--ffmpeg", default=None)
    parser.add_argument("--ffprobe", default=None)
    parser.add_argument("--no-reingest", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    started = time.time()
    try:
        result = fetch_and_store(args)
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
    result["duration_ms"] = int((time.time() - started) * 1000)
    emit(result, 0)


if __name__ == "__main__":
    main()
