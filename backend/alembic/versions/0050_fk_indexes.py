"""Foreign-key leading-column indexes (Phase 16 standards)

Revision ID: 0050_fk_indexes
Revises: 0049_receipt_options
Create Date: 2026-11-29

79 FK columns had no usable leading-column index.  Every statement uses
``CREATE INDEX IF NOT EXISTS`` so a partially applied or manually pre-created
index converges instead of failing.  No cascade/ON DELETE/ON UPDATE behaviour
is touched here; this migration only adds lookup indexes.

Downgrade drops exactly the indexes listed below and nothing else.
"""
from alembic import op

revision = '0050_fk_indexes'
down_revision = '0049_receipt_options'
branch_labels = None
depends_on = None


# (index name, table, column)
FK_INDEXES = (
    ('ix_admin_recovery_codes_used_by', 'admin_recovery_codes', 'used_by'),
    ('ix_approval_requests_branch_id', 'approval_requests', 'branch_id'),
    ('ix_approval_requests_requester_user_id', 'approval_requests', 'requester_user_id'),
    ('ix_approval_requests_reviewer_user_id', 'approval_requests', 'reviewer_user_id'),
    ('ix_audit_log_branch_id', 'audit_log', 'branch_id'),
    ('ix_backup_points_created_by', 'backup_points', 'created_by'),
    ('ix_backup_points_imported_by', 'backup_points', 'imported_by'),
    ('ix_credit_settlements_branch_id', 'credit_settlements', 'branch_id'),
    ('ix_credit_settlements_sale_id', 'credit_settlements', 'sale_id'),
    ('ix_damage_loss_records_approved_by', 'damage_loss_records', 'approved_by'),
    ('ix_damage_loss_records_item_id', 'damage_loss_records', 'item_id'),
    ('ix_day_ends_completed_by', 'day_ends', 'completed_by'),
    ('ix_day_ends_day_session_id', 'day_ends', 'day_session_id'),
    ('ix_day_sessions_shift_end_by', 'day_sessions', 'shift_end_by'),
    ('ix_day_sessions_started_by', 'day_sessions', 'started_by'),
    ('ix_document_counters_branch_id', 'document_counters', 'branch_id'),
    ('ix_document_events_actor_user_id', 'document_events', 'actor_user_id'),
    ('ix_exchanges_branch_id', 'exchanges', 'branch_id'),
    ('ix_exchanges_replacement_sale_id', 'exchanges', 'replacement_sale_id'),
    ('ix_exchanges_return_id', 'exchanges', 'return_id'),
    ('ix_expenses_approved_by', 'expenses', 'approved_by'),
    ('ix_expenses_category_id', 'expenses', 'category_id'),
    ('ix_expenses_entered_by', 'expenses', 'entered_by'),
    ('ix_idempotency_keys_user_id', 'idempotency_keys', 'user_id'),
    ('ix_import_batches_approved_by', 'import_batches', 'approved_by'),
    ('ix_import_batches_branch_id', 'import_batches', 'branch_id'),
    ('ix_import_batches_uploaded_by', 'import_batches', 'uploaded_by'),
    ('ix_import_staging_rows_batch_id', 'import_staging_rows', 'batch_id'),
    ('ix_invoice_templates_created_by', 'invoice_templates', 'created_by'),
    ('ix_items_category_id', 'items', 'category_id'),
    ('ix_items_item_type_id', 'items', 'item_type_id'),
    ('ix_login_events_user_id', 'login_events', 'user_id'),
    ('ix_other_cash_in_branch_id', 'other_cash_in', 'branch_id'),
    ('ix_other_cash_in_day_session_id', 'other_cash_in', 'day_session_id'),
    ('ix_other_cash_in_entered_by', 'other_cash_in', 'entered_by'),
    ('ix_other_income_approved_by', 'other_income', 'approved_by'),
    ('ix_other_income_entered_by', 'other_income', 'entered_by'),
    ('ix_product_warranties_branch_id', 'product_warranties', 'branch_id'),
    ('ix_product_warranties_sale_line_id', 'product_warranties', 'sale_line_id'),
    ('ix_product_warranties_serialized_unit_id', 'product_warranties', 'serialized_unit_id'),
    ('ix_purchase_lots_item_id', 'purchase_lots', 'item_id'),
    ('ix_purchase_lots_purchase_line_id', 'purchase_lots', 'purchase_line_id'),
    ('ix_purchases_supplier_id', 'purchases', 'supplier_id'),
    ('ix_record_versions_changed_by', 'record_versions', 'changed_by'),
    ('ix_reload_entries_day_session_id', 'reload_entries', 'day_session_id'),
    ('ix_reload_entries_entered_by', 'reload_entries', 'entered_by'),
    ('ix_repair_parts_item_id', 'repair_parts', 'item_id'),
    ('ix_repair_parts_stock_movement_id', 'repair_parts', 'stock_movement_id'),
    ('ix_repair_warranties_repair_id', 'repair_warranties', 'repair_id'),
    ('ix_repairs_authorized_by', 'repairs', 'authorized_by'),
    ('ix_repairs_customer_id', 'repairs', 'customer_id'),
    ('ix_restore_events_actor_user_id', 'restore_events', 'actor_user_id'),
    ('ix_restore_events_backup_point_id', 'restore_events', 'backup_point_id'),
    ('ix_restore_events_branch_id', 'restore_events', 'branch_id'),
    ('ix_return_lines_item_id', 'return_lines', 'item_id'),
    ('ix_return_lines_original_sale_line_id', 'return_lines', 'original_sale_line_id'),
    ('ix_returns_branch_id', 'returns', 'branch_id'),
    ('ix_returns_cashier_id', 'returns', 'cashier_id'),
    ('ix_role_permissions_permission_id', 'role_permissions', 'permission_id'),
    ('ix_sale_lines_serialized_unit_id', 'sale_lines', 'serialized_unit_id'),
    ('ix_sales_cashier_id', 'sales', 'cashier_id'),
    ('ix_sales_customer_id', 'sales', 'customer_id'),
    ('ix_serialized_units_purchase_lot_id', 'serialized_units', 'purchase_lot_id'),
    ('ix_stock_adjustments_approved_by', 'stock_adjustments', 'approved_by'),
    ('ix_stock_adjustments_branch_id', 'stock_adjustments', 'branch_id'),
    ('ix_stock_adjustments_item_id', 'stock_adjustments', 'item_id'),
    ('ix_stock_movements_item_id', 'stock_movements', 'item_id'),
    ('ix_target_progress_snapshots_captured_by', 'target_progress_snapshots', 'captured_by'),
    ('ix_users_role_id', 'users', 'role_id'),
    ('ix_warranty_claims_branch_id', 'warranty_claims', 'branch_id'),
    ('ix_warranty_claims_created_by', 'warranty_claims', 'created_by'),
    ('ix_warranty_claims_item_id', 'warranty_claims', 'item_id'),
    ('ix_warranty_claims_product_warranty_id', 'warranty_claims', 'product_warranty_id'),
    ('ix_warranty_defaults_item_id', 'warranty_defaults', 'item_id'),
    ('ix_warranty_document_events_actor_user_id', 'warranty_document_events', 'actor_user_id'),
    ('ix_warranty_document_events_manual_document_id', 'warranty_document_events', 'manual_document_id'),
    ('ix_warranty_document_events_warranty_id', 'warranty_document_events', 'warranty_id'),
    ('ix_warranty_holdings_branch_id', 'warranty_holdings', 'branch_id'),
    ('ix_warranty_holdings_item_id', 'warranty_holdings', 'item_id'),
)


def upgrade() -> None:
    for name, table, column in FK_INDEXES:
        op.execute(f'CREATE INDEX IF NOT EXISTS {name} ON {table} ({column})')


def downgrade() -> None:
    for name, _table, _column in FK_INDEXES:
        op.execute(f'DROP INDEX IF EXISTS {name}')
