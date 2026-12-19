import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../ui/modals';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ShopProvider } from '../features/settings/ShopContext';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    api: vi.fn(),
    checkServerHealth: vi.fn().mockResolvedValue({ status: 'ok' }),
    currentUser: vi.fn().mockReturnValue({ role: 'ADMIN', display_name: 'Kaveen Perera' }),
  };
});

vi.mock('../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { api } from '../api/client';
import { ExpensesTab } from '../features/pos/POSHome';
import { RolePermissionsManager } from '../features/users/RolePermissionsManager';
import { Purchases } from '../features/purchases/Purchases';
import { AppHeader } from '../components/AppHeader';
import { HeldBillsPanel } from '../components/HeldBillsPanel';
import { UserManagement } from '../features/users/UserManagement';
import { DayEnd } from '../features/finance/DayEnd';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/admin/expense-categories') {
      return [
        { id: 'cat-1', name: 'Electricity & Utilities' },
        { id: 'cat-2', name: 'Shop Rent' },
      ];
    }
    if (path === '/admin/pending-expenses' || path === '/admin/pending-other-income') return [];
    if (path === '/admin/roles') {
      return [
        { role_id: 'r-admin', code: 'ADMIN', name: 'Admin', permissions: ['ADMIN_ALL'] },
        { role_id: 'r-cashier', code: 'CASHIER', name: 'Cashier', permissions: ['SALE_CREATE', 'CASH_VIEW'] },
      ];
    }
    if (path === '/admin/permissions') {
      return [
        { code: 'SALE_CREATE', name: 'Create sale', description: 'Ring up sales' },
        { code: 'SALE_VOID', name: 'Void sale', description: 'Void completed sales' },
        { code: 'CASH_VIEW', name: 'View cash', description: 'View expected cash' },
        { code: 'BACKUP_RUN', name: 'Run backup', description: 'Start backup' },
      ];
    }
    if (path === '/admin/suppliers') return [{ supplier_id: 's1', name: 'Acme Distributors' }];
    if (path === '/items/masters') return { categories: [], item_types: [] };
    if (path.startsWith('/held-bills')) return [];
    if (path.startsWith('/purchases')) return [];
    if (path === '/permissions/mine') return [{ code: 'PURCHASE_ENTRY' }];
    if (path === '/day/status') return { expected_cash: '1500.00', status: 'OPEN', day_session_id: 'd1', business_date: '2026-12-20' };
    if (path === '/backup/status') return { status: 'OK' };
    if (path.startsWith('/admin/users/managed')) return { items: [], total: 0 };
    if (path.startsWith('/targets')) return [];
    return [];
  });
});

afterEach(() => cleanup());

describe('Chunk 16 — Modern UI Polish', () => {
  it('Part A: Expenses form shows full category select row, labeled drawer checkbox, disabled submit state, and btn-secondary btn-sm Refresh', async () => {
    const { container } = render(
      <ModalProvider>
        <ExpensesTab isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    const refreshBtn = await screen.findByRole('button', { name: 'Refresh' });
    expect(refreshBtn).toHaveClass('btn-secondary', 'btn-sm');

    const categoryRow = container.querySelector('.expenses-category-field .category-select-row') as HTMLElement;
    expect(categoryRow).toBeInTheDocument();
    const select = within(categoryRow).getByRole('combobox', { name: 'Expense category' });
    await waitFor(() => expect(select).toHaveValue('cat-1'));
    expect(within(select).getByRole('option', { name: 'Electricity & Utilities' })).toBeInTheDocument();
    expect(within(categoryRow).getByRole('button', { name: '+ New Category' })).toHaveClass('btn-secondary', 'btn-sm');

    const drawerRow = container.querySelector('.expenses-drawer-row') as HTMLElement;
    expect(drawerRow).toBeInTheDocument();
    const checkbox = within(drawerRow).getByRole('checkbox', { name: /Deduct from Cash Drawer/i });
    expect(checkbox).toBeEnabled();

    const addBtn = screen.getByRole('button', { name: 'Add Expense' });
    expect(addBtn).toHaveClass('btn-primary', 'btn-md');
    expect(addBtn).toBeDisabled();

    fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), { target: { value: '250.00' } });
    expect(addBtn).toBeEnabled();
  });

  it('Part B: Manage Roles modal uses compact 2-column grid, section headers with select-all, filter, and sticky footer', async () => {
    const onClose = vi.fn();
    const { container } = render(
      <ModalProvider>
        <RolePermissionsManager onClose={onClose} />
      </ModalProvider>,
    );

    await screen.findByText('Cashier');
    const modal = document.querySelector('.role-permissions-modal') as HTMLElement;
    expect(modal).toBeInTheDocument();
    expect(modal.querySelector('.role-permissions-body')).toBeInTheDocument();
    const footer = modal.querySelector('.role-permissions-footer') as HTMLElement;
    expect(footer).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Save Permissions' })).toHaveClass('btn-primary');

    // Role card header
    expect(modal.querySelector('.role-code-badge')).toHaveTextContent('CASHIER');
    expect(modal.querySelectorAll('.permission-grid').length).toBeGreaterThanOrEqual(3);

    // Per-section select-all checkbox toggles all permissions in Sale group
    const selectAllSale = screen.getByRole('checkbox', { name: 'Select all Sale permissions' });
    expect(selectAllSale).not.toBeChecked();
    fireEvent.click(selectAllSale);
    expect(selectAllSale).toBeChecked();

    // Filter permissions
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter permissions' }), { target: { value: 'backup' } });
    expect(screen.getByText('Run backup')).toBeInTheDocument();
    expect(screen.queryByText('Create sale')).not.toBeInTheDocument();

    fireEvent.click(within(footer).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container).toBeTruthy();
  });

  it('Part C: Purchases header hierarchy, sticky footer, centered empty state Add Line button, and History Refresh', async () => {
    const { container } = render(
      <ModalProvider>
        <Purchases isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    const newPurchaseBtn = await screen.findByRole('button', { name: 'New Purchase' });
    const heldBtn = screen.getByRole('button', { name: /Held Purchases \(0\)/ });
    const historyBtn = screen.getByRole('button', { name: 'History' });
    expect(newPurchaseBtn).toHaveClass('btn-primary', 'btn-md');
    expect(heldBtn).toHaveClass('btn-secondary', 'btn-md');
    expect(historyBtn).toHaveClass('btn-secondary', 'btn-md');

    const empty = container.querySelector('.purchase-empty') as HTMLElement;
    expect(empty).toBeInTheDocument();
    expect(within(empty).getByRole('button', { name: '+ Add Line' })).toHaveClass('btn-primary', 'btn-md');

    const stickyFooter = container.querySelector('.purchase-sticky-footer') as HTMLElement;
    expect(stickyFooter).toBeInTheDocument();
    expect(within(stickyFooter).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(stickyFooter).getByRole('button', { name: 'Save Purchase' })).toBeDisabled();

    fireEvent.click(historyBtn);
    const refreshBtn = await screen.findByRole('button', { name: 'Refresh' });
    expect(refreshBtn).toHaveClass('btn-secondary', 'btn-sm');
  });

  it('Part D: AppHeader user menu opens dropdown, runs Settings/Logout, and closes on outside click and Escape', async () => {
    const onLogout = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <ThemeProvider>
        <ShopProvider>
          <div>
            <AppHeader
              title="POS"
              user={{ display_name: 'Kaveen Perera', role: 'ADMIN' }}
              onLogout={onLogout}
              onOpenSettings={onOpenSettings}
            />
            <button type="button">Outside</button>
          </div>
        </ShopProvider>
      </ThemeProvider>,
    );

    const trigger = screen.getByRole('button', { name: /User menu for Kaveen Perera/i });
    expect(trigger).toHaveTextContent('KP');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // Open menu
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Account menu' });
    expect(within(menu).getByText('ADMIN')).toBeInTheDocument();

    // Close on outside click
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // Re-open and close on Escape
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // Settings action
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: /Settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // Logout action
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: /Logout/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('Part F: HeldBillsPanel, UserManagement, and DayEnd use standardized button weights and eyebrows', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/held-bills')) {
        return [{
          id: 'h1',
          hold_type: 'SALE',
          label: 'Walk-in',
          item_count: 2,
          total_amount: '500.00',
          created_at: '2026-12-20T10:00:00Z',
          updated_at: '2026-12-20T10:00:00Z',
          cashier_id: 'u1',
          cashier_name: 'Cashier',
        }];
      }
      if (path === '/day/status') return { status: 'OPEN', day_session_id: 'd1', business_date: '2026-12-20', expected_cash: '0' };
      if (path === '/backup/status') return { status: 'OK' };
      if (path.startsWith('/admin/users/managed')) return { items: [], total: 0 };
      if (path.startsWith('/targets')) return [];
      return [];
    });

    const { unmount } = render(
      <ModalProvider>
        <HeldBillsPanel
          holdType="SALE"
          isAdmin
          currentHasItems={false}
          onClose={vi.fn()}
          onResumed={vi.fn()}
          onChanged={vi.fn()}
        />
      </ModalProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Refresh' })).toHaveClass('btn-secondary', 'btn-sm');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('btn-ghost-danger', 'btn-sm');
    unmount();

    const { unmount: unmountUsers } = render(
      <ModalProvider>
        <UserManagement isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );
    expect(await screen.findByRole('button', { name: /Manage Roles/i })).toHaveClass('btn-secondary', 'btn-md');
    unmountUsers();

    render(
      <ModalProvider>
        <DayEnd isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );
    expect(await screen.findByText('CASH & DAY')).toHaveClass('eyebrow');
    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveClass('btn-secondary', 'btn-sm');
  });
});
