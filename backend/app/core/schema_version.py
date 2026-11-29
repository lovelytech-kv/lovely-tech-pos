"""Non-blocking startup guard: DB alembic_version vs migration head in code.

This is deliberately a *warning only*.  It never raises into application
startup: a shop must still be able to open the POS when the DB is temporarily
unreachable.  The authoritative schema check is ``scripts/check_schema_drift.py``
(run before deployment), because a version string alone cannot catch a column
that was manually dropped while alembic_version stayed at head.
"""
from __future__ import annotations

import ast
import logging
from pathlib import Path

import psycopg

from app.core.config import settings

logger = logging.getLogger("app.schema")

_BACKEND_ROOT = Path(__file__).resolve().parents[2]
_VERSIONS_DIR = _BACKEND_ROOT / "alembic" / "versions"


def _literal_assignment(node: ast.Assign, name: str):
    for target in node.targets:
        if isinstance(target, ast.Name) and target.id == name:
            try:
                return ast.literal_eval(node.value)
            except (ValueError, SyntaxError):
                return None
    return None


def code_alembic_heads() -> list[str]:
    """Return every revision that is not referenced as a down_revision."""
    revisions: set[str] = set()
    down_revisions: set[str] = set()
    if not _VERSIONS_DIR.exists():
        return []
    for path in sorted(_VERSIONS_DIR.glob("*.py")):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        except (OSError, SyntaxError):
            continue
        for node in tree.body:
            if not isinstance(node, ast.Assign):
                continue
            revision = _literal_assignment(node, "revision")
            down = _literal_assignment(node, "down_revision")
            if isinstance(revision, str) and revision:
                revisions.add(revision)
            if isinstance(down, str) and down:
                down_revisions.add(down)
            elif isinstance(down, (tuple, list)):
                down_revisions.update(item for item in down if isinstance(item, str))
    return sorted(revisions - down_revisions)


def db_alembic_versions() -> list[str]:
    url = settings.database_url.replace("postgresql+psycopg://", "postgresql://")
    with psycopg.connect(
        url,
        options="-c default_transaction_read_only=on",
        connect_timeout=2,
    ) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT version_num FROM alembic_version")
            return sorted(row[0] for row in cur.fetchall())


def verify_alembic_version() -> dict[str, object]:
    """Compare versions and emit a structured warning on mismatch. Never raises."""
    try:
        heads = code_alembic_heads()
        db_versions = db_alembic_versions()
    except Exception as exc:  # DB down / table absent: startup must continue
        logger.warning(
            "alembic version check skipped: %s",
            exc,
            extra={"event": "alembic_version_check_skipped", "error_type": type(exc).__name__},
        )
        return {"ok": False, "error": str(exc)}

    ok = heads == db_versions
    if not ok:
        logger.warning(
            "schema version mismatch: code head(s) %s != database %s",
            heads,
            db_versions,
            extra={
                "event": "alembic_version_mismatch",
                "code_heads": heads,
                "db_versions": db_versions,
            },
        )
    else:
        logger.info(
            "schema version in sync: %s",
            heads,
            extra={"event": "alembic_version_ok", "version": heads},
        )
    return {"ok": ok, "code_heads": heads, "db_versions": db_versions}
