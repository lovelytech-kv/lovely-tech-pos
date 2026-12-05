"""Chunk 30a — startup auto-migration helpers (no database writes)."""
from __future__ import annotations

from pathlib import Path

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
