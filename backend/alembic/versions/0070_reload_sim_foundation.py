"""Chunk 7a - Reload & SIM backend foundation.

Revision ID: 0070_reload_sim_foundation
Revises: 0069_chunk6b_unit_tracking
Create Date: 2026-12-16

Additive-only migration: creates the five Reload & SIM tables.  No existing
table is altered, no historical row is migrated or deleted, and no ledger
entries are created.  Downgrade drops only the tables created here.
"""
from alembic import op

revision = '0070_reload_sim_foundation'
down_revision = '0069_chunk6b_unit_tracking'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS reload_sim_brands (
            id UUID PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            reload_profit_percent NUMERIC(5, 2) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_reload_sim_brands_profit_percent CHECK (
                reload_profit_percent IS NULL OR
                (reload_profit_percent >= 0 AND reload_profit_percent <= 100)
            )
        )
        """
    )
    op.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_reload_sim_brands_lower_name '
        'ON reload_sim_brands (lower(name))'
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS reload_topups (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            brand_id UUID NOT NULL REFERENCES reload_sim_brands(id) ON DELETE RESTRICT,
            amount NUMERIC(18, 2) NOT NULL,
            source VARCHAR(10) NOT NULL,
            business_date DATE NOT NULL,
            notes TEXT NULL,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_reload_topups_amount_positive CHECK (amount > 0),
            CONSTRAINT ck_reload_topups_source CHECK (source IN ('DRAWER', 'OWNER'))
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_reload_topups_branch_date '
        'ON reload_topups (branch_id, business_date)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_reload_topups_brand '
        'ON reload_topups (brand_id)'
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS reload_customer_sales (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            brand_id UUID NOT NULL REFERENCES reload_sim_brands(id) ON DELETE RESTRICT,
            payment_method VARCHAR(20) NOT NULL,
            amount NUMERIC(18, 2) NOT NULL,
            business_date DATE NOT NULL,
            notes TEXT NULL,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_reload_customer_sales_amount_positive CHECK (amount > 0),
            CONSTRAINT ck_reload_customer_sales_payment_method CHECK (
                payment_method IN ('CASH', 'ONLINE')
            )
        )
        """
    )
    op.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_reload_customer_sales_branch_brand_payment_date '
        'ON reload_customer_sales (branch_id, brand_id, payment_method, business_date)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_reload_customer_sales_branch_date '
        'ON reload_customer_sales (branch_id, business_date)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_reload_customer_sales_brand '
        'ON reload_customer_sales (brand_id)'
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS sim_buys (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            brand_id UUID NOT NULL REFERENCES reload_sim_brands(id) ON DELETE RESTRICT,
            unit_buy_price NUMERIC(18, 2) NOT NULL,
            quantity INTEGER NOT NULL,
            total_cost NUMERIC(18, 2) NOT NULL,
            drawer_effect BOOLEAN NOT NULL DEFAULT TRUE,
            business_date DATE NOT NULL,
            notes TEXT NULL,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_sim_buys_unit_price_positive CHECK (unit_buy_price > 0),
            CONSTRAINT ck_sim_buys_quantity_positive CHECK (quantity > 0),
            CONSTRAINT ck_sim_buys_total_cost_positive CHECK (total_cost > 0)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_sim_buys_branch_brand_date '
        'ON sim_buys (branch_id, brand_id, business_date)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_sim_buys_brand '
        'ON sim_buys (brand_id)'
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS sim_sales (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            brand_id UUID NOT NULL REFERENCES reload_sim_brands(id) ON DELETE RESTRICT,
            unit_sale_price NUMERIC(18, 2) NOT NULL,
            quantity INTEGER NOT NULL,
            total_amount NUMERIC(18, 2) NOT NULL,
            payment_method VARCHAR(20) NOT NULL,
            business_date DATE NOT NULL,
            notes TEXT NULL,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_sim_sales_unit_price_positive CHECK (unit_sale_price > 0),
            CONSTRAINT ck_sim_sales_quantity_positive CHECK (quantity > 0),
            CONSTRAINT ck_sim_sales_total_amount_positive CHECK (total_amount > 0),
            CONSTRAINT ck_sim_sales_payment_method CHECK (
                payment_method IN ('CASH', 'ONLINE')
            )
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_sim_sales_branch_brand_date '
        'ON sim_sales (branch_id, brand_id, business_date)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_sim_sales_brand '
        'ON sim_sales (brand_id)'
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS sim_sales')
    op.execute('DROP TABLE IF EXISTS sim_buys')
    op.execute('DROP TABLE IF EXISTS reload_customer_sales')
    op.execute('DROP TABLE IF EXISTS reload_topups')
    op.execute('DROP TABLE IF EXISTS reload_sim_brands')
