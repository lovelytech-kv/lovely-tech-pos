"""Generate a deterministic schema snapshot for drift detection.

Usage:
    python scripts/generate_schema_snapshot.py [--output backend/app/backup/expected_schema.json]
                                               [--database-url postgresql://...]

The snapshot is intentionally *semantic* (tables, columns, indexes, constraints,
sequences and enum types) rather than a raw pg_dump.  It is sorted at every
level so two runs against the same database produce byte-identical JSON.

This script is READ-ONLY with respect to the database: the connection is opened
with ``default_transaction_read_only=on``.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from _db_safety import print_target

try:
    import psycopg
except ImportError:  # pragma: no cover - operator-facing message
    print("psycopg is required (it is already a backend dependency)", file=sys.stderr)
    raise SystemExit(2)

REPO_ROOT = Path(__file__).resolve().parents[1]
# The snapshot now lives inside the backend package so packaged builds and the
# restore drill do not depend on the repository's scripts/ folder at runtime.
DEFAULT_OUTPUT = REPO_ROOT / "backend" / "app" / "backup" / "expected_schema.json"
DEFAULT_ENV_FILE = REPO_ROOT / "backend" / ".env"

SCHEMA_VERSION = 1


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader (no extra dependency, keeps scripts standalone)."""
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        # Existing environment always wins.
        os.environ.setdefault(key, value)


def _database_url(explicit: str | None) -> str:
    if explicit:
        return explicit
    if os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    _load_dotenv(DEFAULT_ENV_FILE)
    if os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    raise SystemExit("DATABASE_URL not found (pass --database-url or set it in backend/.env)")


def _normalise_url(url: str) -> str:
    """psycopg wants postgresql://; SQLAlchemy URLs carry the +psycopg driver."""
    return url.replace("postgresql+psycopg://", "postgresql://").replace(
        "postgresql+psycopg2://", "postgresql://"
    )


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


def generate(database_url: str) -> dict[str, Any]:
    url = _normalise_url(database_url)
    with psycopg.connect(
        url,
        options="-c default_transaction_read_only=on",
        connect_timeout=10,
    ) as conn:
        return collect_schema(conn)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--database-url", default=None)
    args = parser.parse_args(argv)

    database_url = _database_url(args.database_url)
    print_target("generate_schema_snapshot.py", database_url)
    snapshot = generate(database_url)
    text = json.dumps(snapshot, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(text, encoding="utf-8", newline="\n")
    print(
        f"Wrote {args.output} "
        f"({len(snapshot['tables'])} tables, "
        f"{sum(len(t['columns']) for t in snapshot['tables'].values())} columns)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
