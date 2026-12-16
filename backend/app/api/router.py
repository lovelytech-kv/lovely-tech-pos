from fastapi import APIRouter
from app.api.routes import auth, sales, reports, permissions, operations, returns, exchanges, warranty, purchases, inventory, admin, backup, documents, stock_control, items, customers, provisioning, history_import, branch_profile, setup, session_settings, shop_identity, machine, invoice_templates, system, ledger, errors, preferences, custom_reports, brands, phone_models

api_router = APIRouter(prefix="/api/v1")

api_router.include_router(system.router)
api_router.include_router(errors.router)
api_router.include_router(auth.router)
api_router.include_router(setup.router)
api_router.include_router(shop_identity.router)
api_router.include_router(machine.router)
api_router.include_router(sales.router)
api_router.include_router(reports.router)
api_router.include_router(custom_reports.router)
api_router.include_router(ledger.router)
api_router.include_router(permissions.router)

api_router.include_router(operations.router)
api_router.include_router(returns.router)
api_router.include_router(exchanges.router)
api_router.include_router(warranty.router)
api_router.include_router(purchases.router)
api_router.include_router(inventory.router)

api_router.include_router(admin.router)
api_router.include_router(session_settings.router)
api_router.include_router(preferences.router)
api_router.include_router(branch_profile.router)
api_router.include_router(history_import.router)
api_router.include_router(backup.router)
api_router.include_router(documents.router)
api_router.include_router(stock_control.router)
api_router.include_router(provisioning.router)

api_router.include_router(items.router)
api_router.include_router(brands.router)
api_router.include_router(phone_models.router)
api_router.include_router(customers.router)
api_router.include_router(invoice_templates.router)