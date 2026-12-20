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


def test_pg_dump_deparse_only_index_where_rewrite_is_tolerated():
    expected = (
        "((status)::text = ANY ((ARRAY['OPEN'::character varying, "
        "'SHIFT_ENDED'::character varying])::text[]))"
    )
    actual = (
        "((status)::text = ANY (ARRAY[('OPEN'::character varying)::text, "
        "('SHIFT_ENDED'::character varying)::text]))"
    )
    item = {
        "kind": "index_diff",
        "table": "day_sessions",
        "name": "ix_day_sessions_open_unique",
        "changes": {"where": {"expected": expected, "actual": actual}},
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is True


def test_real_index_where_difference_is_not_tolerated():
    item = {
        "kind": "index_diff",
        "table": "day_sessions",
        "name": "ix_day_sessions_open_unique",
        "changes": {
            "where": {
                "expected": "((status)::text = ANY ((ARRAY['OPEN'::character varying, 'SHIFT_ENDED'::character varying])::text[]))",
                "actual": "((status)::text = 'OPEN'::text)",
            }
        },
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is False


def test_index_diff_with_other_fields_is_not_tolerated():
    expected = "((status)::text = ANY ((ARRAY['OPEN'::character varying])::text[]))"
    actual = "((status)::text = ANY (ARRAY[('OPEN'::character varying)::text]))"
    item = {
        "kind": "index_diff",
        "table": "day_sessions",
        "name": "ix_day_sessions_open_unique",
        "changes": {
            "where": {"expected": expected, "actual": actual},
            "unique": {"expected": True, "actual": False},
        },
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is False


def test_index_where_missing_on_one_side_is_not_tolerated():
    item = {
        "kind": "index_diff",
        "table": "day_sessions",
        "name": "ix_day_sessions_open_unique",
        "changes": {
            "where": {"expected": "((status)::text = 'OPEN'::text)", "actual": None}
        },
    }
    assert restore_drill._is_pg_dump_deparse_equivalent(item) is False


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


# ---------------------------------------------------------------------------
# Chunk 13c — bundled tool discovery + superuser maintenance connection
# ---------------------------------------------------------------------------
SOURCE_URL = "postgresql+psycopg://lovely_pos:secret@127.0.0.1:5432/lovely_tech_test15"


def test_resolve_tools_error_lists_searched_paths(monkeypatch):
    from app.core import pg_tools

    monkeypatch.setattr(pg_tools, "find_pg_tool", lambda name: None)
    monkeypatch.setattr(
        pg_tools,
        "searched_pg_locations",
        lambda: [r"C:\Program Files\Lovely Tech POS\pgsql\bin", "PATH"],
    )

    with pytest.raises(restore_drill.DrillConfigError) as excinfo:
        restore_drill.resolve_tools()

    message = str(excinfo.value)
    assert message.startswith("pg tools not found in bundled path or PATH. Checked: [")
    assert r"C:\Program Files\Lovely Tech POS\pgsql\bin" in message
    assert "PATH" in message
    assert "psql" in message and "createdb" in message


def test_superuser_credentials_prefer_config_then_installer_file(monkeypatch):
    from app.core import env_bootstrap
    from app.core.config import settings

    monkeypatch.setattr(settings, "pg_superuser", "postgres_cfg")
    monkeypatch.setattr(settings, "pg_superuser_password", "cfgpass")
    monkeypatch.setattr(
        env_bootstrap,
        "stored_credentials",
        lambda: {"superuser": "postgres_file", "superuser_password": "filepass"},
    )
    assert restore_drill.superuser_credentials() == ("postgres_cfg", "cfgpass")

    monkeypatch.setattr(settings, "pg_superuser", "")
    monkeypatch.setattr(settings, "pg_superuser_password", "")
    assert restore_drill.superuser_credentials() == ("postgres_file", "filepass")

    monkeypatch.setattr(env_bootstrap, "stored_credentials", lambda: {})
    assert restore_drill.superuser_credentials() == ("postgres", None)


def test_superuser_maintenance_url_uses_postgres_user_and_trust_auth(monkeypatch):
    from app.core import env_bootstrap
    from app.core.config import settings

    monkeypatch.setattr(settings, "pg_superuser", "")
    monkeypatch.setattr(settings, "pg_superuser_password", "")
    monkeypatch.setattr(
        env_bootstrap,
        "stored_credentials",
        lambda: {"superuser": "postgres", "superuser_password": "super-secret"},
    )
    with_password = restore_drill.build_superuser_maintenance_url(SOURCE_URL)
    assert with_password == "postgresql+psycopg://postgres:super-secret@127.0.0.1:5432/postgres"

    monkeypatch.setattr(env_bootstrap, "stored_credentials", lambda: {})
    trust_url = restore_drill.build_superuser_maintenance_url(SOURCE_URL)
    assert trust_url == "postgresql+psycopg://postgres@127.0.0.1:5432/postgres"
    assert "secret" not in trust_url


def test_resolve_maintenance_url_prefers_superuser_and_falls_back_to_app_role(monkeypatch):
    from app.core import env_bootstrap
    from app.core.config import settings

    monkeypatch.setattr(settings, "pg_superuser", "")
    monkeypatch.setattr(settings, "pg_superuser_password", "")
    monkeypatch.setattr(
        env_bootstrap,
        "stored_credentials",
        lambda: {"superuser": "postgres", "superuser_password": "super-secret"},
    )
    probed = []
    url, using_superuser = restore_drill.resolve_maintenance_url(
        SOURCE_URL, probe=lambda candidate: probed.append(candidate)
    )
    assert using_superuser is True
    assert url.startswith("postgresql+psycopg://postgres:super-secret@")
    assert probed == [url]

    def unavailable(_url):
        raise RuntimeError("password authentication failed")

    fallback_url, using_superuser = restore_drill.resolve_maintenance_url(
        SOURCE_URL, probe=unavailable
    )
    assert using_superuser is False
    assert fallback_url == MAINTENANCE_URL


def test_createdb_permission_error_includes_role_grant_and_superuser_guidance():
    message = restore_drill.createdb_permission_error(SOURCE_URL)
    assert "ALTER ROLE lovely_pos CREATEDB;" in message
    assert "LTPOS_PG_SUPERUSER" in message
    assert "LTPOS_PG_SUPERUSER_PASSWORD" in message
    assert "db_credentials.json" in message


def test_create_restore_database_assigns_owner_when_created_by_superuser(monkeypatch):
    calls = []
    monkeypatch.setattr(restore_drill._drill, "_run", lambda cmd, **kwargs: calls.append(cmd))

    restore_drill.create_restore_database(
        {"createdb": "createdb"},
        "postgresql+psycopg://postgres:super-secret@127.0.0.1:5432/postgres",
        owner="lovely_pos",
    )

    assert len(calls) == 1
    cmd = calls[0]
    assert cmd[0] == "createdb"
    assert "--maintenance-db" in cmd
    assert "--owner=lovely_pos" in cmd
    assert cmd[-1] == "lovely_tech_restore_test"
