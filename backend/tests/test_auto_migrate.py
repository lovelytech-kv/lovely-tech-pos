"""Chunk 30a — startup auto-migration helpers (no database writes)."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from alembic.script import ScriptDirectory

import run


def test_alembic_config_points_at_bundled_migration_tree():
    config = run._alembic_config()
    location = Path(config.get_main_option("script_location"))
    if not location.is_absolute():
        location = (run.BASE_DIR / location).resolve()
    assert (location / "env.py").is_file()
    assert (location / "versions" / "0061_saved_reports.py").is_file()


def test_revision_stage_detection_reaches_0049_before_bootstrap():
    script = ScriptDirectory.from_config(run._alembic_config())
    assert run._is_at_or_before_0049(set(), script) is True
    assert run._is_at_or_before_0049({"0049_receipt_options"}, script) is True
    assert run._is_at_or_before_0049({"0061_saved_reports"}, script) is False
    assert run._is_at_or_before_0049({"0049_receipt_options", "0061_saved_reports"}, script) is False


@pytest.mark.skipif(sys.platform != "win32", reason="parent probe is Windows-specific")
def test_parent_liveness_probe_recognises_a_live_and_exited_process():
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        assert run._parent_is_alive(child.pid) is True
    finally:
        child.terminate()
        child.wait(timeout=10)
    assert run._parent_is_alive(child.pid) is False


def test_parent_pid_rejects_malformed_values(monkeypatch):
    monkeypatch.setenv("LTPOS_PARENT_PID", "not-a-number")
    assert run._parent_pid() is None
    monkeypatch.setenv("LTPOS_PARENT_PID", "0")
    assert run._parent_pid() is None
    monkeypatch.setenv("LTPOS_PARENT_PID", "4242")
    assert run._parent_pid() == 4242
