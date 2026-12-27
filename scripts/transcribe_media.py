#!/usr/bin/env python3
"""Local speech-to-text with faster-whisper (no paid APIs, no uploads).

Transcribes a local audio or video file, splits long segments into short
caption-sized cues (at most --max-words-per-line words), writes JSON / SRT / VTT
sidecars when requested and prints a single JSON document on stdout:

  {"ok": true, "language": "en", "language_probability": 0.99,
   "duration_sec": 12.3, "model": "base",
   "cues": [{"start_sec": 0.0, "end_sec": 2.1, "text": "..."}],
   "words": [{"start_sec": 0.0, "end_sec": 0.4, "word": "..."}],
   "files": {"json": "...", "srt": "...", "vtt": "..."}}

The model is loaded through faster-whisper (CTranslate2). The first run for a
given model name downloads weights from Hugging Face into the local cache
(~/.cache/huggingface); nothing is uploaded. Reusable entry point:
`transcribe_file(...)` (used by deep_ref_analyze.py --transcribe).

Usage:
  python3 scripts/transcribe_media.py --input clip.mp4 [--model base]
      [--device auto] [--compute-type int8] [--language en]
      [--output-json out.json] [--output-srt out.srt] [--output-vtt out.vtt]
      [--word-timestamps] [--max-words-per-line 7] [--ffmpeg PATH]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from _vizpex_common import ScriptError, clamp, emit, fail, find_binary, rnd, run_command, write_json_file, write_text_file  # noqa: E402

DEFAULT_MODEL = "base"


def _format_timestamp(seconds: float, decimal_separator: str, hour_separator: str = ":") -> str:
    total_ms = int(round(max(0.0, seconds) * 1000))
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}{hour_separator}{minutes:02d}{hour_separator}{secs:02d}{decimal_separator}{ms:03d}"


def cues_to_srt(cues: List[Dict[str, Any]]) -> str:
    blocks: List[str] = []
    for index, cue in enumerate(cues, start=1):
        start = _format_timestamp(float(cue["start_sec"]), ",")
        end = _format_timestamp(float(cue["end_sec"]), ",")
        text = str(cue.get("text", "")).strip()
        blocks.append(f"{index}\n{start} --> {end}\n{text}\n")
    return "\n".join(blocks)


def cues_to_vtt(cues: List[Dict[str, Any]]) -> str:
    lines = ["WEBVTT", ""]
    for index, cue in enumerate(cues, start=1):
        start = _format_timestamp(float(cue["start_sec"]), ".")
        end = _format_timestamp(float(cue["end_sec"]), ".")
        text = str(cue.get("text", "")).strip()
        lines.append(f"{index}")
        lines.append(f"{start} --> {end}")
        lines.append(text)
        lines.append("")
    return "\n".join(lines) + "\n"


GLUED_PUNCTUATION = ",.!?;:%)]}"


def _join_word_tokens(raw_tokens: List[str]) -> str:
    """Join whisper word tokens, preserving natural spacing without double spaces."""
    parts: List[str] = []
    for index, token in enumerate(raw_tokens):
        stripped = token.strip()
        if not stripped:
            continue
        if index == 0:
            parts.append(stripped)
        elif token[:1].isspace() or stripped[:1] not in GLUED_PUNCTUATION:
            parts.append(" " + stripped)
        else:
            parts.append(stripped)
    return " ".join("".join(parts).split())


def _split_segment_into_cues(
    segment: Dict[str, Any],
    max_words: int,
    duration_limit: Optional[float],
) -> List[Dict[str, Any]]:
    """Split a whisper segment into chunked cues of at most max_words words."""
    words: List[Dict[str, Any]] = []
    for raw_word in segment.get("words") or []:
        text = str(raw_word.get("word", "")).strip()
        if not text:
            continue
        start = raw_word.get("start")
        end = raw_word.get("end")
        if start is None or end is None:
            continue
        words.append({"token": str(raw_word.get("word", "")), "start": float(start), "end": float(end)})

    seg_start = float(segment.get("start") or 0.0)
    seg_end = float(segment.get("end") or seg_start)
    seg_text = str(segment.get("text", "")).strip()

    if not words:
        if not seg_text:
            return []
        return [_make_cue(seg_start, seg_end, seg_text, duration_limit)]

    cues: List[Dict[str, Any]] = []
    for offset in range(0, len(words), max_words):
        chunk = words[offset : offset + max_words]
        text = _join_word_tokens([w["token"] for w in chunk])
        if not text:
            continue
        cues.append(_make_cue(chunk[0]["start"], chunk[-1]["end"], text, duration_limit))
    return cues


def _make_cue(start: float, end: float, text: str, duration_limit: Optional[float]) -> Dict[str, Any]:
    start = max(0.0, float(start))
    end = max(start, float(end))
    if end - start < 0.05:
        end = start + 0.05
    if duration_limit is not None and duration_limit > 0:
        end = min(end, max(duration_limit, start + 0.05))
    return {"start_sec": rnd(start, 3), "end_sec": rnd(end, 3), "text": " ".join(text.split())}


def _resolve_device(device: str) -> str:
    if device in ("cpu", "cuda"):
        return device
    # auto: prefer CUDA only when CTranslate2 reports a CUDA device.
    try:
        import ctranslate2  # type: ignore

        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _resolve_compute_type(compute_type: str, device: str) -> str:
    value = (compute_type or "int8").strip()
    if device == "cpu" and value in ("float16", "int8_float16"):
        return "int8"
    return value


def _decode_audio_to_array(input_path: str, ffmpeg_path: Optional[str]) -> Tuple[Optional[Any], Optional[str], int]:
    """Decode audio to a 16 kHz mono float32 numpy array with FFmpeg.

    faster-whisper can accept a numpy waveform directly, which avoids depending
    on a particular PyAV build for container demuxing. Returns
    (waveform, error, sample_rate); waveform is None when FFmpeg decoding is
    unavailable so the caller can fall back to faster-whisper's own decoder.
    """
    ffmpeg = None
    try:
        ffmpeg = find_binary(ffmpeg_path, "VIZPEX_FFMPEG", ["ffmpeg"])
    except ScriptError:
        ffmpeg = None
    if not ffmpeg:
        return None, None, 16000
    import array as _array

    try:
        code, raw, stderr = run_command(
            [ffmpeg, "-v", "error", "-nostdin", "-i", input_path, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-acodec", "pcm_s16le", "-"],
            timeout=300.0,
            binary_stdout=True,
        )
    except ScriptError as exc:
        return None, exc.message, 16000
    if code != 0 or not raw:
        return None, stderr.strip()[:300] or "FFmpeg produced no audio samples.", 16000
    samples = _array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    if sys.byteorder == "big":
        samples.byteswap()
    try:
        import numpy as np  # type: ignore

        waveform = np.frombuffer(samples.tobytes(), dtype=np.int16).astype(np.float32) / 32768.0
    except Exception:
        return None, None, 16000
    return waveform, None, 16000


def transcribe_file(
    input_path: str,
    model_name: str = DEFAULT_MODEL,
    device: str = "auto",
    compute_type: str = "int8",
    language: Optional[str] = None,
    max_words_per_line: int = 7,
    word_timestamps: bool = False,
    ffmpeg_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Transcribe a local media file and return the transcript payload."""
    if not os.path.isfile(input_path):
        raise ScriptError("INPUT_NOT_FOUND", f"Input media file not found: {input_path}")
    if os.path.getsize(input_path) == 0:
        raise ScriptError("INPUT_EMPTY", f"Input media file is empty: {input_path}")

    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception as exc:  # pragma: no cover - depends on the environment
        raise ScriptError(
            "DEPENDENCY_MISSING",
            "faster-whisper is not installed. Install it with: pip install faster-whisper",
            {"missing": "faster_whisper", "import_error": str(exc)},
        )

    # Decode the audio to 16 kHz mono with FFmpeg first (robust against PyAV version drift).
    waveform, decode_error, _rate = _decode_audio_to_array(input_path, ffmpeg_path)
    audio_input: Any = waveform if waveform is not None else input_path
    if waveform is not None and len(waveform) < 400:  # < 25 ms of audio
        raise ScriptError("INPUT_HAS_NO_AUDIO", "The input contains no decodable audio samples to transcribe.")

    resolved_device = _resolve_device(device)
    resolved_compute = _resolve_compute_type(compute_type, resolved_device)
    started = time.time()
    try:
        model = WhisperModel(model_name, device=resolved_device, compute_type=resolved_compute)
    except Exception as exc:
        raise ScriptError(
            "MODEL_LOAD_FAILED",
            f"Could not load the faster-whisper model '{model_name}' ({resolved_device}/{resolved_compute}): {exc}",
            {"model": model_name, "device": resolved_device, "compute_type": resolved_compute},
        )

    transcribe_kwargs: Dict[str, Any] = {
        "language": language or None,
        "word_timestamps": True,
        "beam_size": 5,
        "vad_filter": False,
        "condition_on_previous_text": True,
    }
    try:
        segments_iter, info = model.transcribe(audio_input, **transcribe_kwargs)
    except Exception as exc:
        if waveform is not None:
            # Retry letting faster-whisper decode the file itself (covers unusual FFmpeg failures).
            try:
                segments_iter, info = model.transcribe(input_path, **transcribe_kwargs)
            except Exception as retry_exc:
                raise ScriptError(
                    "TRANSCRIBE_FAILED",
                    f"faster-whisper could not transcribe the file: {retry_exc}",
                    {"ffmpeg_decode_error": decode_error},
                )
        else:
            raise ScriptError("TRANSCRIBE_FAILED", f"faster-whisper could not transcribe the file: {exc}", {"ffmpeg_decode_error": decode_error})

    duration_limit = float(getattr(info, "duration", 0.0) or 0.0) or None
    max_words = int(clamp(max_words_per_line, 1, 50))
    cues: List[Dict[str, Any]] = []
    words_out: List[Dict[str, Any]] = []
    try:
        for segment in segments_iter:
            seg = {
                "start": getattr(segment, "start", 0.0),
                "end": getattr(segment, "end", 0.0),
                "text": getattr(segment, "text", ""),
                "words": [
                    {"word": getattr(w, "word", ""), "start": getattr(w, "start", None), "end": getattr(w, "end", None)}
                    for w in (getattr(segment, "words", None) or [])
                ],
            }
            cues.extend(_split_segment_into_cues(seg, max_words, duration_limit))
            if word_timestamps:
                for w in seg["words"]:
                    text = str(w["word"]).strip()
                    if text and w["start"] is not None and w["end"] is not None:
                        words_out.append({"start_sec": rnd(w["start"], 3), "end_sec": rnd(w["end"], 3), "word": text})
    except Exception as exc:
        raise ScriptError("TRANSCRIBE_FAILED", f"faster-whisper failed while decoding segments: {exc}")

    # Make sure cue boundaries are monotonic and non-overlapping.
    cleaned: List[Dict[str, Any]] = []
    for cue in cues:
        if not cue["text"]:
            continue
        if cleaned and cue["start_sec"] < cleaned[-1]["start_sec"]:
            cue["start_sec"] = cleaned[-1]["start_sec"]
        if cleaned and cue["end_sec"] <= cue["start_sec"]:
            cue["end_sec"] = rnd(cue["start_sec"] + 0.05, 3)
        cleaned.append(cue)

    full_text = " ".join(cue["text"] for cue in cleaned)
    elapsed_ms = int((time.time() - started) * 1000)
    return {
        "ok": True,
        "language": getattr(info, "language", None) or language,
        "language_probability": rnd(getattr(info, "language_probability", None), 4),
        "duration_sec": rnd(getattr(info, "duration", None), 3),
        "model": model_name,
        "device": resolved_device,
        "compute_type": resolved_compute,
        "cue_count": len(cleaned),
        "word_count": len(full_text.split()),
        "text": full_text,
        "cues": cleaned,
        "words": words_out,
        "duration_ms": elapsed_ms,
    }


def load_transcript_for_deep_analysis(
    input_path: str,
    model_name: str = DEFAULT_MODEL,
    language: Optional[str] = None,
    ffmpeg_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Return a deep_ref_analyze-friendly transcript block (never raises)."""
    try:
        result = transcribe_file(
            input_path,
            model_name=model_name,
            device=os.environ.get("VIZPEX_WHISPER_DEVICE", "auto"),
            compute_type=os.environ.get("VIZPEX_WHISPER_COMPUTE_TYPE", "int8"),
            language=language,
            max_words_per_line=7,
            word_timestamps=False,
            ffmpeg_path=ffmpeg_path,
        )
    except ScriptError as exc:
        return {"available": False, "source": "faster-whisper", "error": exc.message, "code": exc.code, "segments": []}
    except Exception as exc:  # pragma: no cover - defensive
        return {"available": False, "source": "faster-whisper", "error": str(exc), "segments": []}
    return {
        "available": len(result["cues"]) > 0,
        "source": "faster-whisper",
        "model": result["model"],
        "language": result["language"],
        "language_probability": result["language_probability"],
        "segments": [{"start_sec": c["start_sec"], "end_sec": c["end_sec"], "text": c["text"]} for c in result["cues"]],
        "text": result["text"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Transcribe a local audio/video file with faster-whisper.")
    parser.add_argument("--input", required=True, help="Local audio or video file to transcribe.")
    parser.add_argument("--model", default=os.environ.get("VIZPEX_WHISPER_MODEL", DEFAULT_MODEL), help="faster-whisper model name (tiny, base, small, medium, large-v3).")
    parser.add_argument("--device", default=os.environ.get("VIZPEX_WHISPER_DEVICE", "auto"), help="auto | cpu | cuda")
    parser.add_argument("--compute-type", default=os.environ.get("VIZPEX_WHISPER_COMPUTE_TYPE", "int8"), dest="compute_type", help="CTranslate2 compute type (int8, float16, float32 ...).")
    parser.add_argument("--language", default=None, help="Spoken language code (omit to auto-detect).")
    parser.add_argument("--output-json", default=None, dest="output_json", help="Write the full transcript JSON here.")
    parser.add_argument("--output-srt", default=None, dest="output_srt", help="Write SRT subtitles here.")
    parser.add_argument("--output-vtt", default=None, dest="output_vtt", help="Write WebVTT subtitles here.")
    parser.add_argument("--word-timestamps", action="store_true", dest="word_timestamps", help="Include the per-word timing array in the output.")
    parser.add_argument("--max-words-per-line", type=int, default=7, dest="max_words_per_line", help="Maximum words per caption cue (default 7).")
    parser.add_argument("--ffmpeg", default=None, help="FFmpeg executable path (accepted for parity with other helpers).")
    parser.add_argument("--json", action="store_true", help="JSON output is always printed; accepted for consistency.")
    args = parser.parse_args()

    try:
        result = transcribe_file(
            input_path=args.input,
            model_name=args.model,
            device=args.device,
            compute_type=args.compute_type,
            language=args.language,
            max_words_per_line=args.max_words_per_line,
            word_timestamps=args.word_timestamps,
            ffmpeg_path=args.ffmpeg,
        )
    except ScriptError as exc:
        fail(exc.code, exc.message, exc.details, exc.exit_code)
        return  # unreachable

    files: Dict[str, str] = {}
    try:
        if args.output_json:
            write_json_file(args.output_json, result)
            files["json"] = str(Path(args.output_json).resolve())
        if args.output_srt:
            write_text_file(args.output_srt, cues_to_srt(result["cues"]))
            files["srt"] = str(Path(args.output_srt).resolve())
        if args.output_vtt:
            write_text_file(args.output_vtt, cues_to_vtt(result["cues"]))
            files["vtt"] = str(Path(args.output_vtt).resolve())
    except OSError as exc:
        fail("OUTPUT_WRITE_FAILED", f"Could not write transcript sidecar files: {exc}")

    result["files"] = files
    emit(result, 0)


if __name__ == "__main__":
    main()
