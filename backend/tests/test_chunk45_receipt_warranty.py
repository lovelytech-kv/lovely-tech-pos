"""Chunk 45 — receipt warranty details.

Covers the schema toggle, the migration contract, and the warranty snapshot
embedded in sale lines so a receipt reprint can show the period and expiry.
"""
from datetime import date
from pathlib import Path
from types import SimpleNamespace

from app.api.routes.sales import _warranty_fields
from app.schemas.invoice_template import InvoiceTemplateCreate, InvoiceTemplateUpdate


def test_template_create_defaults_warranty_details_off():
    payload = InvoiceTemplateCreate(name='Counter', paper_size='80mm')
    assert payload.show_warranty_details is False


def test_template_update_accepts_warranty_details_toggle():
    payload = InvoiceTemplateUpdate(show_warranty_details=True)
    assert payload.show_warranty_details is True


def test_warranty_fields_without_warranty_are_empty():
    data = _warranty_fields(None)
    assert data['warranty_type'] is None
    assert data['warranty_expiry_date'] is None
    assert data['warranty_days'] is None


def test_warranty_fields_include_period_and_expiry():
    warranty = SimpleNamespace(
        warranty_no='WAR-000123',
        warranty_type='MONTHS',
        duration_value=12,
        start_date=date(2026, 12, 12),
        expiry_date=date(2027, 12, 12),
        custom_rule=None,
        status='ACTIVE',
    )
    data = _warranty_fields(warranty)
    assert data['warranty_no'] == 'WAR-000123'
    assert data['warranty_type'] == 'MONTHS'
    assert data['warranty_duration_value'] == 12
    assert data['warranty_days'] == 365
    assert data['warranty_expiry_date'] == date(2027, 12, 12)
    assert data['warranty_status'] == 'ACTIVE'


def test_migration_adds_warranty_details_idempotently():
    migration = Path(__file__).parents[1] / 'alembic' / 'versions' / '0064_receipt_warranty.py'
    content = migration.read_text(encoding='utf-8')
    assert "revision = '0064_receipt_warranty'" in content
    assert 'ADD COLUMN IF NOT EXISTS show_warranty_details BOOLEAN NOT NULL DEFAULT false' in content
