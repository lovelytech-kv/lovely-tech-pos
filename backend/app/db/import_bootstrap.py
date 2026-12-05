"""Bootstrap the two legacy ``import_*`` tables that migration 0050 expects.

Migration ``0050_fk_indexes`` creates indexes on ``import_batches`` and
``import_staging_rows``. Those tables existed in the released databases (and in
``app/backup/expected_schema.json``), but the original ``ImportMapping``
migration was never committed (see the 0035 placeholder), so a brand-new
database has no way to create them. 0050 aborts with ``UndefinedTable`` and a
fresh shop install can never reach head.

Migrations 0050-0061 are frozen for this release, so the startup migrator
pre-creates the two tables with exactly the shape recorded in the schema
snapshot. The statements are ``CREATE TABLE IF NOT EXISTS`` and run only while
the database is being brought up to 0049/head, so an existing shop database is
never touched.
"""
from __future__ import annotations

from sqlalchemy import inspect, text

LEGACY_IMPORT_TABLES: tuple[tuple[str, str], ...] = (
    (
        "import_batches",
        """
        CREATE TABLE IF NOT EXISTS import_batches (
            id UUID NOT NULL,
            branch_id UUID NOT NULL,
            uploaded_by UUID NOT NULL,
            approved_by UUID,
            filename VARCHAR(255) NOT NULL,
            status VARCHAR(50) NOT NULL DEFAULT 'PENDING_APPROVAL',
            uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            approved_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT import_batches_pkey PRIMARY KEY (id),
            CONSTRAINT import_batches_branch_id_fkey
                FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE RESTRICT,
            CONSTRAINT import_batches_uploaded_by_fkey
                FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT,
            CONSTRAINT import_batches_approved_by_fkey
                FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE RESTRICT
        )
        """,
    ),
    (
        "import_staging_rows",
        """
        CREATE TABLE IF NOT EXISTS import_staging_rows (
            id UUID NOT NULL,
            batch_id UUID NOT NULL,
            row_number INTEGER NOT NULL,
            row_type VARCHAR(50) NOT NULL,
            raw_data JSON NOT NULL,
            validation_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
            error_details TEXT,
            reference_id UUID,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT import_staging_rows_pkey PRIMARY KEY (id),
            CONSTRAINT import_staging_rows_batch_id_fkey
                FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE CASCADE
        )
        """,
    ),
    (
        "import_mappings",
        """
        CREATE TABLE IF NOT EXISTS import_mappings (
            id UUID NOT NULL,
            batch_id UUID NOT NULL,
            import_type VARCHAR(50) NOT NULL,
            source_column VARCHAR(255) NOT NULL,
            target_field VARCHAR(255) NOT NULL,
            transform_hint VARCHAR(50),
            is_required VARCHAR(10) NOT NULL DEFAULT 'false',
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT import_mappings_pkey PRIMARY KEY (id),
            CONSTRAINT import_mappings_batch_id_fkey
                FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE CASCADE,
            CONSTRAINT uq_import_mapping_batch_source UNIQUE (batch_id, source_column),
            CONSTRAINT uq_import_mapping_batch_target UNIQUE (batch_id, target_field)
        )
        """,
    ),
)


def ensure_legacy_import_tables(connection) -> list[str]:
    """Create the legacy import tables when missing; return the created names."""
    existing = set(inspect(connection).get_table_names())
    created: list[str] = []
    for name, statement in LEGACY_IMPORT_TABLES:
        if name in existing:
            continue
        connection.execute(text(statement))
        created.append(name)
    return created
