"""Safety and selection tests for scripts/restore_drill.py (no database needed)."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parents[2] / "scripts" / "restore_drill.py"
spec = importlib.util.spec_from_file_location("restore_drill", SCRIPT)
restore_drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore_drill)

MAGIC_V1 = b"LTPOS-BACKUP-V1\n"
MAGIC_V2 = b"LTPOS-BACKUP-V2\n"


def test_restore_target_is_the_fixed_drill_database():
    restore_drill.assert_restore_target("lovely_tech_restore_test")


@pytest.mark.parametrize(
    "name",
    ["lovely_tech_pos", "LOVELY_TECH_POS", "x_lovely_tech_pos_backup", "lovely_tech_test15", "", "public"],
)
def test_restore_target_refuses_anything_else(name):
    with pytest.raises(restore_drill.DrillConfigError):
        restore_drill.assert_restore_target(name)


def test_restore_url_keeps_server_and_credentials_but_changes_database():
    url = restore_drill.build_restore_url(
        "postgresql+psycopg://lovely_pos:secret@127.0.0.1:5432/lovely_tech_test15"
    )
    assert url.endswith("/lovely_tech_restore_test")
    assert "lovely_pos:secret@127.0.0.1:5432" in url


def test_pg_dump_deparse_only_constraint_rewrite_is_tolerated():
    expected = (
        "CHECK (((paper_size)::text = ANY ((ARRAY['80mm'::character varying, "
        "'A4'::character varying])::text[])))"
    )
    actual = (
        "CHECK (((paper_size)::text = ANY (ARRAY[('80mm'::character varying)::text, "
        "('A4'::character varying)::text])))"
    )
    item = {
        "kind": "constraint_diff",
        "table": "invoice_templates",
        "name": "ck_invoice_templates_paper_size",
        "changes": {"definition": {"expected": expected, "actual": actual}},
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is True


def test_real_constraint_difference_is_not_tolerated():
    item = {
        "kind": "constraint_diff",
        "table": "invoice_templates",
        "name": "ck_invoice_templates_paper_size",
        "changes": {
            "definition": {
                "expected": "CHECK (paper_size = ANY (ARRAY['80mm', 'A4']))",
                "actual": "CHECK (paper_size = ANY (ARRAY['80mm']))",
            }
        },
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is False


def test_missing_table_is_not_tolerated_as_deparse_noise():
    assert restore_drill._is_pg_dump_deparse_equivalent(
        {"kind": "table_missing", "table": "ledger_entries", "name": "ledger_entries"}
    ) is False


def test_latest_v2_backup_skips_newer_v1(tmp_path):
    older_v2 = tmp_path / "older.ltbak"
    older_v2.write_bytes(MAGIC_V2 + b"payload")
    newer_v1 = tmp_path / "newer.ltbak"
    newer_v1.write_bytes(MAGIC_V1 + b"payload")
    os.utime(older_v2, (1_000_000, 1_000_000))
    os.utime(newer_v1, (2_000_000, 2_000_000))
    assert restore_drill.find_latest_v2_backup(tmp_path) == older_v2


def test_no_v2_backup_is_a_config_error(tmp_path):
    (tmp_path / "only-v1.ltbak").write_bytes(MAGIC_V1 + b"payload")
    with pytest.raises(restore_drill.DrillConfigError):
        restore_drill.find_latest_v2_backup(tmp_path)


def test_missing_backup_file_argument_is_rejected(tmp_path):
    with pytest.raises(restore_drill.DrillConfigError):
        restore_drill.parse_args(["--backup-file", str(tmp_path / "missing.ltbak")])


MAINTENANCE_URL = "postgresql+psycopg://lovely_pos:secret@127.0.0.1:5432/postgres"


def _drop_tools():
    return {"dropdb": "dropdb"}


def test_drop_restore_database_succeeds_on_first_attempt(monkeypatch):
    calls, sleeps = [], []
    monkeypatch.setattr(restore_drill, "_run", lambda cmd, **kwargs: calls.append(cmd))
    monkeypatch.setattr(restore_drill.time, "sleep", lambda delay: sleeps.append(delay))

    restore_drill.drop_restore_database(_drop_tools(), MAINTENANCE_URL)

    assert len(calls) == 1
    assert sleeps == []


def test_drop_restore_database_retries_transient_lock_failures(monkeypatch):
    calls, sleeps = [], []

    def flaky(cmd, **kwargs):
        calls.append(cmd)
        if len(calls) < 3:
            raise restore_drill.DrillFailure("permission denied to terminate process")

    monkeypatch.setattr(restore_drill, "_run", flaky)
    monkeypatch.setattr(restore_drill.time, "sleep", lambda delay: sleeps.append(delay))

    restore_drill.drop_restore_database(_drop_tools(), MAINTENANCE_URL)

    assert len(calls) == 3
    assert sleeps == [0.5, 1.0]  # bounded exponential backoff


def test_drop_restore_database_fails_after_bounded_retries(monkeypatch):
    calls, sleeps = [], []

    def always_locked(cmd, **kwargs):
        calls.append(cmd)
        raise restore_drill.DrillFailure("permission denied to terminate process")

    monkeypatch.setattr(restore_drill, "_run", always_locked)
    monkeypatch.setattr(restore_drill.time, "sleep", lambda delay: sleeps.append(delay))

    with pytest.raises(restore_drill.DrillFailure, match="after 3 attempt"):
        restore_drill.drop_restore_database(_drop_tools(), MAINTENANCE_URL)

    assert len(calls) == 3
    assert sleeps == [0.5, 1.0]
