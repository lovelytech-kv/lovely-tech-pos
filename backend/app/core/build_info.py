"""Build SHA resolution shared by startup logs, /health, and error context.

Resolution order:
1. Runtime env vars (``LTPOS_BUILD_SHA``, ``RELEASE_BUILD_SHA``, ``GIT_SHA``).
2. Embedded ``build_info.json`` generated at release build time (for frozen EXE).
3. ``git rev-parse --short HEAD`` in a source checkout.
4. Safe fallback ``"dev"`` when unavailable.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]


def _read_embedded_build_sha() -> str | None:
    candidates = [Path(__file__).with_name("build_info.json")]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.insert(0, Path(meipass) / "app" / "core" / "build_info.json")
    for path in candidates:
        try:
            if not path.is_file():
                continue
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                sha = str(data.get("build_sha") or "").strip()
                if sha:
                    return sha
        except Exception:
            continue
    return None


def _get_git_sha() -> str | None:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=_REPO_ROOT,
            stderr=subprocess.DEVNULL,
            timeout=2,
        ).decode().strip() or None
    except Exception:
        return None


def get_build_sha() -> str:
    for key in ("LTPOS_BUILD_SHA", "RELEASE_BUILD_SHA", "GIT_SHA"):
        val = (os.getenv(key) or "").strip()
        if val:
            return val
    embedded = _read_embedded_build_sha()
    if embedded:
        return embedded
    git_sha = _get_git_sha()
    if git_sha:
        return git_sha
    return "dev"
