"""Importable schema snapshot + drift comparison.

The restore drill used to spawn ``scripts/check_schema_drift.py`` with
``sys.executable``. In a PyInstaller build ``sys.executable`` is the POS
application itself, so that call would recursively start the app. This module
contains the read-only comparison logic and the expected snapshot inside the
backend package so the drill can import it in both development and packaged
builds.

The connection is opened with ``default_transaction_read_only=on`` and only
SELECT statements are issued. This module never writes to the database.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import psycopg

SCHEMA_VERSION = 1

FK_ACTION = {
    "a": "NO ACTION",
    "r": "RESTRICT",
    "c": "CASCADE",
    "n": "SET NULL",
    "d": "SET DEFAULT",
}

CONSTRAINT_TYPE = {
    "p": "primary_key",
    "u": "unique",
    "f": "foreign_key",
    "c": "check",
    "x": "exclusion",
}


def normalise_url(url: str) -> str:
    """psycopg wants postgresql://; SQLAlchemy URLs carry the +psycopg driver."""
    return url.replace("postgresql+psycopg://", "postgresql://").replace(
        "postgresql+psycopg2://", "postgresql://"
    )


def default_expected_path() -> Path | None:
    """Bundled snapshot first, then the repo copy used by operator scripts."""
    bundled = Path(__file__).with_name("expected_schema.json")
    if bundled.is_file():
        return bundled
    # backend/app/backup/schema_drift.py -> repo root
    repo_copy = Path(__file__).resolve().parents[3] / "scripts" / "expected_schema.json"
    if repo_copy.is_file():
        return repo_copy
    return None


def load_expected_schema(path: Path | None = None) -> dict[str, Any] | None:
    path = path or default_expected_path()
    if path is None or not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def collect_schema(conn: psycopg.Connection) -> dict[str, Any]:
    with conn.cursor() as cur:
        # ------------------------------------------------------------------
        # Tables + columns
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT c.relname AS table_name,
                   a.attname AS column_name,
                   format_type(a.atttypid, a.atttypmod) AS data_type,
                   NOT a.attnotnull AS is_nullable,
                   pg_get_expr(d.adbin, d.adrelid) AS column_default,
                   a.attnum
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              JOIN pg_attribute a ON a.attrelid = c.oid
              LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
             WHERE n.nspname = 'public'
               AND c.relkind IN ('r', 'p')
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY c.relname, a.attnum
            """
        )
        tables: dict[str, dict[str, Any]] = {}
        for table, column, data_type, nullable, default, _attnum in cur.fetchall():
            tables.setdefault(table, {"columns": [], "indexes": [], "constraints": []})
            tables[table]["columns"].append(
                {
                    "name": column,
                    "type": data_type,
                    "nullable": bool(nullable),
                    "default": default,
                }
            )

        # ------------------------------------------------------------------
        # Indexes (including primary keys)
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT t.relname AS table_name,
                   i.relname AS index_name,
                   ix.indisunique AS is_unique,
                   ix.indisprimary AS is_primary,
                   am.amname AS method,
                   pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
                   ix.indnkeyatts,
                   ix.indkey,
                   ix.indexrelid
              FROM pg_index ix
              JOIN pg_class i ON i.oid = ix.indexrelid
              JOIN pg_class t ON t.oid = ix.indrelid
              JOIN pg_namespace n ON n.oid = t.relnamespace
              JOIN pg_am am ON am.oid = i.relam
             WHERE n.nspname = 'public'
               AND t.relkind IN ('r', 'p')
             ORDER BY t.relname, i.relname
            """
        )
        for table, name, unique, primary, method, predicate, nkeys, indkey, index_oid in cur.fetchall():
            columns: list[str] = []
            for position in range(1, int(nkeys) + 1):
                cur.execute(
                    "SELECT pg_get_indexdef(%s::oid, %s, true)",
                    (index_oid, position),
                )
                row = cur.fetchone()
                columns.append(row[0] if row else "")
            tables.setdefault(table, {"columns": [], "indexes": [], "constraints": []})
            tables[table]["indexes"].append(
                {
                    "name": name,
                    "unique": bool(unique),
                    "primary": bool(primary),
                    "method": method,
                    "columns": columns,
                    "where": predicate,
                }
            )

        # ------------------------------------------------------------------
        # Constraints (PK / unique / FK / check / exclusion)
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT c.relname AS table_name,
                   con.conname AS constraint_name,
                   con.contype,
                   pg_get_constraintdef(con.oid) AS definition,
                   fcl.relname AS ref_table,
                   con.confdeltype,
                   con.confupdtype,
                   (
                     SELECT array_agg(a.attname ORDER BY k.ord)
                       FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                   ) AS columns,
                   (
                     SELECT array_agg(a.attname ORDER BY k.ord)
                       FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                   ) AS ref_columns
              FROM pg_constraint con
              JOIN pg_class c ON c.oid = con.conrelid
              JOIN pg_namespace n ON n.oid = c.relnamespace
              LEFT JOIN pg_class fcl ON fcl.oid = con.confrelid
             WHERE n.nspname = 'public'
               AND con.contype IN ('p', 'u', 'f', 'c', 'x')
             ORDER BY c.relname, con.conname
            """
        )
        for (
            table,
            name,
            contype,
            definition,
            ref_table,
            deltype,
            updtype,
            columns,
            ref_columns,
        ) in cur.fetchall():
            entry: dict[str, Any] = {
                "name": name,
                "type": CONSTRAINT_TYPE.get(contype, contype),
                "columns": list(columns or []),
                "definition": definition,
            }
            if contype == "f":
                entry["ref_table"] = ref_table
                entry["ref_columns"] = list(ref_columns or [])
                entry["on_delete"] = FK_ACTION.get(deltype, deltype)
                entry["on_update"] = FK_ACTION.get(updtype, updtype)
            tables.setdefault(table, {"columns": [], "indexes": [], "constraints": []})
            tables[table]["constraints"].append(entry)

        # ------------------------------------------------------------------
        # Sequences
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT c.relname AS sequence_name,
                   s.seqstart,
                   s.seqincrement,
                   s.seqmin,
                   s.seqmax,
                   s.seqcycle
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              JOIN pg_sequence s ON s.seqrelid = c.oid
             WHERE n.nspname = 'public'
             ORDER BY c.relname
            """
        )
        sequences = [
            {
                "name": name,
                "start": int(start),
                "increment": int(increment),
                "min": int(minimum),
                "max": int(maximum),
                "cycle": bool(cycle),
            }
            for name, start, increment, minimum, maximum, cycle in cur.fetchall()
        ]

        # ------------------------------------------------------------------
        # Enum types
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT t.typname, e.enumlabel
              FROM pg_type t
              JOIN pg_namespace n ON n.oid = t.typnamespace
              JOIN pg_enum e ON e.enumtypid = t.oid
             WHERE n.nspname = 'public'
             ORDER BY t.typname, e.enumsortorder
            """
        )
        enums: dict[str, list[str]] = {}
        for typname, label in cur.fetchall():
            enums.setdefault(typname, []).append(label)

    # Deterministic ordering everywhere.
    for table_data in tables.values():
        table_data["columns"].sort(key=lambda item: item["name"])
        table_data["indexes"].sort(key=lambda item: item["name"])
        table_data["constraints"].sort(key=lambda item: item["name"])

    return {
        "schema_version": SCHEMA_VERSION,
        "tables": {name: tables[name] for name in sorted(tables)},
        "sequences": sorted(sequences, key=lambda item: item["name"]),
        "enums": {name: sorted(labels) for name, labels in sorted(enums.items())},
    }


def collect_live_schema(database_url: str) -> dict[str, Any]:
    """Collect the schema of a database, read-only."""
    with psycopg.connect(
        normalise_url(database_url),
        options="-c default_transaction_read_only=on",
        connect_timeout=10,
    ) as conn:
        return collect_schema(conn)


# ---------------------------------------------------------------------------
# Comparison
# ---------------------------------------------------------------------------
def _diff_fields(
    expected: dict[str, Any],
    actual: dict[str, Any],
    fields: tuple[str, ...],
) -> dict[str, Any]:
    changes: dict[str, Any] = {}
    for field in fields:
        if expected.get(field) != actual.get(field):
            changes[field] = {"expected": expected.get(field), "actual": actual.get(field)}
    return changes


def _compare_named(
    kind: str,
    table: str,
    expected_items: list[dict[str, Any]],
    actual_items: list[dict[str, Any]],
    fields: tuple[str, ...],
) -> list[dict[str, Any]]:
    drift: list[dict[str, Any]] = []
    expected_by_name = {item["name"]: item for item in expected_items}
    actual_by_name = {item["name"]: item for item in actual_items}

    for name in sorted(set(expected_by_name) - set(actual_by_name)):
        drift.append(
            {
                "kind": f"{kind}_missing",
                "table": table,
                "name": name,
                "expected": expected_by_name[name],
                "actual": None,
            }
        )
    for name in sorted(set(actual_by_name) - set(expected_by_name)):
        drift.append(
            {
                "kind": f"{kind}_extra",
                "table": table,
                "name": name,
                "expected": None,
                "actual": actual_by_name[name],
            }
        )
    for name in sorted(set(expected_by_name) & set(actual_by_name)):
        changes = _diff_fields(expected_by_name[name], actual_by_name[name], fields)
        if changes:
            drift.append(
                {
                    "kind": f"{kind}_diff",
                    "table": table,
                    "name": name,
                    "changes": changes,
                }
            )
    return drift


def compare_schemas(expected: dict[str, Any], actual: dict[str, Any]) -> list[dict[str, Any]]:
    drift: list[dict[str, Any]] = []
    expected_tables = expected.get("tables", {})
    actual_tables = actual.get("tables", {})

    for table in sorted(set(expected_tables) - set(actual_tables)):
        drift.append({"kind": "table_missing", "table": table, "name": table})
    for table in sorted(set(actual_tables) - set(expected_tables)):
        drift.append({"kind": "table_extra", "table": table, "name": table})

    for table in sorted(set(expected_tables) & set(actual_tables)):
        exp = expected_tables[table]
        act = actual_tables[table]
        drift.extend(
            _compare_named(
                "column",
                table,
                exp.get("columns", []),
                act.get("columns", []),
                ("type", "nullable", "default"),
            )
        )
        drift.extend(
            _compare_named(
                "index",
                table,
                exp.get("indexes", []),
                act.get("indexes", []),
                ("unique", "primary", "method", "columns", "where"),
            )
        )
        drift.extend(
            _compare_named(
                "constraint",
                table,
                exp.get("constraints", []),
                act.get("constraints", []),
                ("type", "columns", "definition", "ref_table", "ref_columns", "on_delete", "on_update"),
            )
        )

    drift.extend(
        _compare_named(
            "sequence",
            "",
            expected.get("sequences", []),
            actual.get("sequences", []),
            ("start", "increment", "min", "max", "cycle"),
        )
    )

    expected_enums = expected.get("enums", {})
    actual_enums = actual.get("enums", {})
    for name in sorted(set(expected_enums) - set(actual_enums)):
        drift.append({"kind": "enum_missing", "name": name, "expected": expected_enums[name]})
    for name in sorted(set(actual_enums) - set(expected_enums)):
        drift.append({"kind": "enum_extra", "name": name, "actual": actual_enums[name]})
    for name in sorted(set(expected_enums) & set(actual_enums)):
        if expected_enums[name] != actual_enums[name]:
            drift.append(
                {
                    "kind": "enum_diff",
                    "name": name,
                    "changes": {
                        "labels": {"expected": expected_enums[name], "actual": actual_enums[name]}
                    },
                }
            )
    return drift


def format_drift_line(item: dict[str, Any]) -> str:
    kind = item["kind"]
    table = item.get("table") or ""
    name = item.get("name") or ""
    prefix = f"{table}.{name}" if table else name
    if "changes" in item:
        details = "; ".join(
            f"{field}: expected={value.get('expected')!r} actual={value.get('actual')!r}"
            for field, value in item["changes"].items()
        )
        return f"[{kind}] {prefix} -> {details}"
    if kind.endswith("_missing"):
        return f"[{kind}] {prefix} (present in snapshot, absent in DB)"
    if kind.endswith("_extra"):
        return f"[{kind}] {prefix} (present in DB, absent in snapshot)"
    return f"[{kind}] {prefix}"
