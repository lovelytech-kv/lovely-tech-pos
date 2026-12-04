"""Clean accumulated end-to-end test pollution from a TEST database.

Production-safe by design:

* ``--dry-run`` (the default when neither flag is given) changes nothing.
* ``--confirm`` performs the changes and first writes a fresh verified
  ``.ltbak`` backup through ``app.backup.auto.create_verified_backup``.
* ``app.backup.safety.assert_safe_target`` refuses any database whose name does
  not contain ``test`` (so ``lovely_tech_pos`` can never be targeted).
* Business and audit data is never touched: no sales, purchases, ledger
  entries, error logs or audit log rows are modified or deleted.

What it does:

1. Deletes test-only users whose username matches ``e2e_*``, ``test_*`` or
   ``qa*_*``. Accounts starting with ``admin`` and the ``chunk16*`` accounts
   are kept.
2. Administrators and any account still referenced by business/audit rows are
   deactivated instead of deleted (the append-only audit log, ``login_events``
   and ``idempotency_keys`` keep user FKs and forbid DELETE). Expired session
   artefacts (``user_sessions``, ``password_reset_tokens``) belonging to
   deleted test users are removed first so they do not block the delete.
3. Soft-deletes orphan VERIFIED backup points (no upload-queue row and no
   restore event). Files on disk are left alone.

Usage (from the repo root):

    python scripts/cleanup_test_data.py --dry-run
    python scripts/cleanup_test_data.py --confirm

The script reads DATABASE_URL from ``backend/.env`` (or ``LTPOS_ENV_FILE``).
"""
from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"

MIN_USERS_REMAINING = 10


def _load_app():
    """Import the backend package with backend/ on sys.path."""
    sys.path.insert(0, str(BACKEND_DIR))
    env_file = Path(os.environ.get("LTPOS_ENV_FILE", BACKEND_DIR / ".env"))
    os.environ.setdefault("LTPOS_ENV_FILE", str(env_file))

    from app.backup.safety import assert_safe_target, print_target
    from app.core.config import settings

    return settings, assert_safe_target, print_target


def _as_psycopg_url(database_url: str) -> str:
    if database_url.startswith("postgresql+psycopg://"):
        return "postgresql://" + database_url[len("postgresql+psycopg://"):]
    return database_url


def _candidate_clause() -> str:
    # e2e_*, test_*, and qa*_*; accounts beginning with "admin" and chunk16*
    # are excluded so the operator/admin accounts survive.
    return (
        "(username ILIKE 'e2e\\_%' ESCAPE '\\' "
        "OR username ILIKE 'test\\_%' ESCAPE '\\' "
        "OR username ILIKE 'qa%\\_%' ESCAPE '\\') "
        "AND username NOT ILIKE 'admin%' "
        "AND username NOT ILIKE 'chunk16%'"
    )


def _counts(cur) -> dict[str, int]:
    cur.execute(
        "SELECT count(*), count(*) FILTER (WHERE is_active) FROM users"
    )
    users, active = cur.fetchone()
    cur.execute("SELECT count(*) FROM sales")
    sales = cur.fetchone()[0]
    cur.execute(
        "SELECT count(*) FROM users WHERE username ILIKE 'admin%'"
    )
    admins = cur.fetchone()[0]
    return {
        "users": int(users),
        "active_users": int(active),
        "sales": int(sales),
        "admin_accounts": int(admins),
    }


def _ephemeral_fks(cur) -> list[tuple[str, str]]:
    cur.execute(
        """
        SELECT conrelid::regclass::text, a.attname
        FROM pg_constraint con
        JOIN pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey)
        WHERE con.confrelid = 'users'::regclass AND con.contype = 'f'
        """
    )
    return cur.fetchall()


# Only tables that allow DELETE and are not business/audit records. login_events
# and idempotency_keys are append-only (a trigger rejects DELETE), so users
# referenced by them are deactivated rather than deleted.
EPHEMERAL_TABLES = {
    "user_sessions",
    "password_reset_tokens",
}


def _hard_blockers(cur, user_id, fks: list[tuple[str, str]]) -> list[str]:
    """Non-ephemeral tables that still reference this user."""
    blockers = []
    for table, column in fks:
        if table in EPHEMERAL_TABLES:
            continue
        cur.execute(f"SELECT 1 FROM {table} WHERE {column} = %s LIMIT 1", (user_id,))
        if cur.fetchone():
            blockers.append(f"{table}.{column}")
    return blockers


def _orphan_backup_ids(cur) -> list[str]:
    cur.execute(
        """
        SELECT bp.id
        FROM backup_points bp
        WHERE bp.state = 'VERIFIED'
          AND bp.deleted_at IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM backup_upload_queue q
              WHERE q.backup_point_id = bp.id
          )
          AND NOT EXISTS (
              SELECT 1 FROM restore_events re
              WHERE re.backup_point_id = bp.id
          )
        ORDER BY bp.created_at
        """
    )
    return [str(row[0]) for row in cur.fetchall()]


def _create_pre_cleanup_backup(settings) -> str:
    """Write one fresh verified backup before any row is deleted."""
    from app.backup.auto import create_verified_backup
    from app.db.session import get_session_factory
    from app.models.master import Branch, Role, User
    from sqlalchemy import select

    session = get_session_factory()()
    try:
        branch = session.scalar(select(Branch).where(Branch.is_active.is_(True)).limit(1))
        if branch is None:
            raise RuntimeError("No active branch found; cannot create a backup point")
        admin_role = session.scalar(select(Role).where(Role.code == "ADMIN"))
        actor = session.scalar(
            select(User).where(User.username == "admin").limit(1)
        )
        if actor is None and admin_role is not None:
            actor = session.scalar(
                select(User).where(User.role_id == admin_role.id).limit(1)
            )
        if actor is None:
            raise RuntimeError("No admin user found; cannot audit the backup")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        # Local-only: a cleanup must never wait on (or depend on) Google Drive.
        cfg = settings.model_copy(update={"google_drive_rclone_remote": ""})
        point = create_verified_backup(
            session,
            branch_id=branch.id,
            user_id=actor.id,
            filename=f"pre-cleanup-{stamp}.ltbak",
            cfg=cfg,
        )
        return f"{point.filename} state={point.state} sha256={point.sha256}"
    finally:
        session.close()


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Remove accumulated e2e/test pollution from a test DB."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Show what would change (default).")
    mode.add_argument("--confirm", action="store_true", help="Back up, then apply the cleanup.")
    parser.add_argument(
        "--allow-non-test",
        action="store_true",
        help="Allow a database whose name does not contain 'test' (never use for production).",
    )
    parser.add_argument("--database-url", help="Override DATABASE_URL for this run.")
    args = parser.parse_args()
    confirm = bool(args.confirm)

    settings, assert_safe_target, print_target = _load_app()
    database_url = args.database_url or settings.database_url
    print_target("cleanup_test_data.py", database_url)
    print(f"Mode: {'APPLY (delete/deactivate)' if confirm else 'DRY RUN (no changes)'}")
    assert_safe_target(
        database_url,
        allow_non_test=args.allow_non_test,
        script_name="cleanup_test_data.py",
    )
    if not confirm:
        print("Note: --confirm is required to change anything.\n")

    if confirm:
        print("Creating a fresh verified backup before cleanup ...")
        backup = _create_pre_cleanup_backup(settings)
        print(f"Backup ready: {backup}\n")

    import psycopg
    from psycopg import errors as pg_errors

    url = _as_psycopg_url(database_url)
    with psycopg.connect(url) as conn:
        with conn.cursor() as cur:
            before = _counts(cur)
            print("Before:")
            for key, value in before.items():
                print(f"  {key}: {value}")

            cur.execute(f"SELECT id, username FROM users WHERE {_candidate_clause()} ORDER BY username")
            candidates = cur.fetchall()
            protected_admins = before["admin_accounts"]
            print(f"Test users matched: {len(candidates)}")
            print(f"'admin*' accounts kept: {protected_admins}")

            blockers: dict[str, list[str]] = {}
            deletable = []
            deactivate_only = []
            fks = _ephemeral_fks(cur)
            for user_id, username in candidates:
                if (username or "").lower().startswith("admin"):
                    deactivate_only.append((user_id, username))
                    continue
                cur.execute(
                    "SELECT upper(r.code) FROM users u JOIN roles r ON r.id = u.role_id "
                    "WHERE u.id = %s",
                    (user_id,),
                )
                row = cur.fetchone()
                if row and row[0] == "ADMIN":
                    deactivate_only.append((user_id, username))
                    continue
                found = _hard_blockers(cur, user_id, fks)
                if found:
                    blockers[username] = found
                    deactivate_only.append((user_id, username))
                else:
                    deletable.append((user_id, username))

            orphans = _orphan_backup_ids(cur)
            print(f"Users to delete: {len(deletable)}")
            print(f"Users to deactivate (audit/business FK or ADMIN): {len(deactivate_only)}")
            print(f"Orphan VERIFIED backups to soft-delete: {len(orphans)}")

            remaining = before["users"] - len(deletable)
            if remaining < MIN_USERS_REMAINING:
                print(f"Refusing: fewer than {MIN_USERS_REMAINING} users would remain.")
                conn.rollback()
                return 3

            if not confirm:
                for username, tables in list(blockers.items())[:10]:
                    print(f"  deactivate {username}: referenced by {', '.join(tables[:3])}")
                if len(blockers) > 10:
                    print(f"  ... and {len(blockers) - 10} more referenced accounts")
                print("Dry run complete. Re-run with --confirm to apply.")
                conn.rollback()
                return 0

            # --- Ephemeral test-session rows for users that can be deleted ---
            removed_sessions = 0
            for user_id, _username in deletable:
                for table, column in (
                    ("user_sessions", "user_id"),
                    ("password_reset_tokens", "user_id"),
                ):
                    cur.execute(f"DELETE FROM {table} WHERE {column} = %s", (user_id,))
                    removed_sessions += max(cur.rowcount, 0)
            print(f"Removed test-session rows: {removed_sessions}")

            # --- Delete unreferenced test users (savepoint per user) ---
            deleted_users = 0
            for user_id, username in deletable:
                cur.execute("SAVEPOINT cleanup_user")
                try:
                    cur.execute("DELETE FROM users WHERE id = %s", (user_id,))
                    if cur.rowcount:
                        deleted_users += 1
                    cur.execute("RELEASE SAVEPOINT cleanup_user")
                except pg_errors.ForeignKeyViolation:
                    cur.execute("ROLLBACK TO SAVEPOINT cleanup_user")
                    cur.execute("RELEASE SAVEPOINT cleanup_user")
                    deactivate_only.append((user_id, username))
            print(f"Deleted users: {deleted_users}")

            # --- Deactivate the rest instead of destroying audit history ---
            deactivated = 0
            for user_id, _username in deactivate_only:
                cur.execute(
                    "UPDATE users SET is_active = false, updated_at = now() "
                    "WHERE id = %s AND is_active",
                    (user_id,),
                )
                deactivated += max(cur.rowcount, 0)
            print(f"Deactivated users: {deactivated}")

            # --- Soft-delete orphan verified backup points ---
            backups_soft_deleted = 0
            if orphans:
                cur.execute(
                    "UPDATE backup_points SET deleted_at = now(), updated_at = now() "
                    "WHERE id = ANY(%s::uuid[]) AND deleted_at IS NULL",
                    (orphans,),
                )
                backups_soft_deleted = max(cur.rowcount, 0)
            print(f"Soft-deleted orphan backups: {backups_soft_deleted}")

            after = _counts(cur)
            conn.commit()
            print("\nAfter:")
            for key, value in after.items():
                print(f"  {key}: {value}")
            print("\nSummary:")
            print(f"  users_removed: {deleted_users}")
            print(f"  users_deactivated: {deactivated}")
            print(f"  session_rows_removed: {removed_sessions}")
            print(f"  backups_soft_deleted: {backups_soft_deleted}")
            print(f"  remaining_users: {after['users']}")
            print(f"  remaining_active_users: {after['active_users']}")
            print(f"  remaining_sales: {after['sales']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
