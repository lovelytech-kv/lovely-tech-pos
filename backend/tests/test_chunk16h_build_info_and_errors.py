"""Unit tests for build SHA resolution (Chunk 16h Fix 3)."""
from __future__ import annotations

import json

from app.core import build_info
from app.schemas.error_log import ErrorLogBulkResolveIn, ErrorLogResolveIn
import pytest


def test_build_sha_prefers_env(monkeypatch):
    monkeypatch.setenv("LTPOS_BUILD_SHA", "abc1234")
    monkeypatch.setenv("RELEASE_BUILD_SHA", "def5678")
    assert build_info.get_build_sha() == "abc1234"


def test_build_sha_reads_embedded_file(monkeypatch, tmp_path):
    for key in ("LTPOS_BUILD_SHA", "RELEASE_BUILD_SHA", "GIT_SHA"):
        monkeypatch.delenv(key, raising=False)
    info_file = tmp_path / "app" / "core" / "build_info.json"
    info_file.parent.mkdir(parents=True)
    info_file.write_text(json.dumps({"build_sha": "deadbee"}), encoding="utf-8")
    monkeypatch.setattr(build_info.sys, "_MEIPASS", str(tmp_path), raising=False)
    assert build_info.get_build_sha() == "deadbee"


def test_build_sha_falls_back_to_dev(monkeypatch):
    for key in ("LTPOS_BUILD_SHA", "RELEASE_BUILD_SHA", "GIT_SHA"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(build_info, "_read_embedded_build_sha", lambda: None)
    monkeypatch.setattr(build_info, "_get_git_sha", lambda: None)
    assert build_info.get_build_sha() == "dev"


def test_resolution_note_rejects_whitespace():
    with pytest.raises(ValueError, match="Resolution note is required"):
        ErrorLogResolveIn(resolution_note="   ")
    with pytest.raises(ValueError, match="Resolution note is required"):
        ErrorLogBulkResolveIn(
            ids=["00000000-0000-0000-0000-000000000001"],
            resolution_note="\t\n",
        )
    ok = ErrorLogResolveIn(resolution_note="  Patched bug  ")
    assert ok.resolution_note == "Patched bug"
