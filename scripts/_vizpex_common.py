"""Shared helpers for the Vizpex Python helper scripts.

Standard library only. Every script prints exactly one JSON object on stdout
when invoked with --json (or always, for the scripts the MCP server calls) and
exits non-zero on failure.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple


class ScriptError(Exception):
    """Structured failure that is serialized as {ok: false, code, message}."""

    def __init__(self, code: str, message: str, details: Optional[Dict[str, Any]] = None, exit_code: int = 1) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details
        self.exit_code = exit_code


def iso_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def emit(payload: Dict[str, Any], exit_code: int = 0) -> None:
    """Write one JSON object to stdout and exit."""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()
    raise SystemExit(exit_code)


def fail(code: str, message: str, details: Optional[Dict[str, Any]] = None, exit_code: int = 1) -> None:
    emit({"ok": False, "code": code, "message": message, **({"details": details} if details else {})}, exit_code)


def log(message: str) -> None:
    """Diagnostics go to stderr so stdout stays a single JSON document."""
    sys.stderr.write(f"[vizpex] {message}\n")
    sys.stderr.flush()


def run_command(
    cmd: Sequence[str],
    timeout: float = 120.0,
    cwd: Optional[str] = None,
    env: Optional[Dict[str, str]] = None,
    binary_stdout: bool = False,
    text: bool = True,
) -> Tuple[int, Any, str]:
    """Run a subprocess with an argument array (never a shell string)."""
    try:
        proc = subprocess.run(
            list(cmd),
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            shell=False,
            check=False,
        )
    except FileNotFoundError:
        raise ScriptError("BINARY_NOT_FOUND", f"Executable not found: {cmd[0]}")
    except subprocess.TimeoutExpired:
        raise ScriptError("PROCESS_TIMEOUT", f"Command timed out after {timeout:.0f}s: {cmd[0]} {cmd[1] if len(cmd) > 1 else ''}".strip())
    except OSError as exc:
        raise ScriptError("PROCESS_FAILED", f"Could not start {cmd[0]}: {exc}")
    stderr = proc.stderr.decode("utf-8", errors="replace") if isinstance(proc.stderr, bytes) else str(proc.stderr or "")
    if binary_stdout:
        return proc.returncode, proc.stdout, stderr
    stdout = proc.stdout.decode("utf-8", errors="replace") if isinstance(proc.stdout, bytes) else str(proc.stdout or "")
    return proc.returncode, stdout, stderr


def find_binary(explicit: Optional[str], env_var: str, candidates: Iterable[str]) -> Optional[str]:
    """Resolve an executable from an explicit path, an env var, or PATH."""
    for value in (explicit, os.environ.get(env_var)):
        if value and value.strip():
            resolved = resolve_executable(value.strip())
            if resolved:
                return resolved
            # Explicit paths should report clearly rather than silently falling back.
            if os.path.sep in value:
                raise ScriptError("BINARY_NOT_FOUND", f"{env_var} points to a missing executable: {value}")
    for name in candidates:
        resolved = resolve_executable(name)
        if resolved:
            return resolved
    return None


def resolve_executable(value: str) -> Optional[str]:
    expanded = os.path.expanduser(value)
    if os.path.sep in expanded:
        return expanded if os.path.isfile(expanded) and os.access(expanded, os.X_OK) else None
    return shutil.which(expanded)


def require_binary(explicit: Optional[str], env_var: str, candidates: Iterable[str], label: str) -> str:
    found = find_binary(explicit, env_var, candidates)
    if not found:
        raise ScriptError("BINARY_NOT_FOUND", f"{label} was not found. Install it or point {env_var} at the executable.")
    return found


def run_version(binary: str) -> Optional[str]:
    try:
        code, out, err = run_command([binary, "-version"], timeout=10)
        if code == 0:
            first = (out or err).strip().splitlines()
            return first[0] if first else None
    except ScriptError:
        return None
    return None


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def rnd(value: Any, digits: int = 3) -> Optional[float]:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return round(number, digits)


def parse_json_loose(text: str) -> Optional[Any]:
    """Parse JSON, tolerating log lines printed before/after the JSON document."""
    text = text.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        pass
    # Try the largest trailing {...} block.
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except ValueError:
            return None
    return None


def read_json_file(path: str) -> Optional[Any]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def write_json_file(path: str, payload: Any) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    os.replace(tmp, path)


def write_text_file(path: str, content: str) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as handle:
        handle.write(content)
    os.replace(tmp, path)


def safe_float(value: Any) -> Optional[float]:
    if value is None or value == "N/A" or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def sanitize_slug(text: str, max_len: int = 48) -> str:
    out = []
    for ch in text.lower():
        if ch.isalnum():
            out.append(ch)
        elif out and out[-1] != "_":
            out.append("_")
    slug = "".join(out).strip("_")
    return (slug or "asset")[:max_len].rstrip("_") or "asset"
