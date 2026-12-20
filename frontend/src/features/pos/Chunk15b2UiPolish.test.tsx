import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';
import { ThemeProvider } from '../../theme/ThemeProvider';
import { ShopProvider } from '../settings/ShopContext';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: vi.fn(),
    apiLocal: vi.fn(),
    checkServerHealth: vi.fn().mockResolvedValue({ status: 'ok' }),
    currentUser: vi.fn().mockReturnValue({ role: 'ADMIN', display_name: 'Admin' }),
  };
});

vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { api } from '../../api/client';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { HomeDashboard } from '../home/HomeDashboard';
import { SettingsPanel } from '../settings/SettingsPanel';
import { DashboardPanel } from '../reload_sim/DashboardPanel';
import { ReturnsWorkspace } from '../returns/ReturnsWorkspace';
import { SalesTab } from './POSHome';
import { SalesHistory } from '../sales/SalesHistory';
import { StockMovements } from '../stock/StockMovements';
import { ErrorLogPanel } from '../admin/ErrorLogPanel';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.documentElement.dataset.density = 'comfortable';
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/branch/public') return { name: 'Lovely Tech', developer_phone: null };
    if (path === '/day/status') return { status: 'OPEN', expected_cash: null };
    if (path === '/permissions/mine') return [{ code: 'ITEM_ADD' }, { code: 'RETURN_CREATE' }];
    if (path === '/preferences/pos') {
      return { default_discount_method: 'RS', invoice_auto_print: false, default_payment_method: 'CASH' };
    }
    if (path === '/preferences/dashboard') return { widgets: {} };
    if (path === '/reports/sales-summary') return { sales_count: 0, sales_total: '0.00' };
    if (path === '/reports/target-progress') return [];
    if (path === '/repairs') return [];
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/purchases/pending-costs')) return [];
    if (path === '/items/pending-review') return [];
    if (path.startsWith('/sales?')) {
      return {
        items: [{
          sale_id: 'sale-1',
          invoice_no: 'LVT-000108',
          sale_datetime: '2026-12-19T10:00:00Z',
          customer_name: 'Nimal',
          customer_contact: '0712290008',
          item_count: 1,
          items_summary: 'Cable',
          grand_total: '500.00',
          payment_summary: 'Cash',
          payment_methods: ['CASH'],
          cashier_name: 'Admin',
          cashier_id: 'u1',
          status: 'COMPLETED',
          is_voided: false,
        }],
        total: 1,
        has_more: false,
      };
    }
    if (path === '/sales/LVT-000108') {
      return {
        sale_id: 'sale-1',
        invoice_no: 'LVT-000108',
        sale_datetime: '2026-12-19T10:00:00Z',
        grand_total: '500.00',
        version: 1,
        lines: [],
      };
    }
    if (path.startsWith('/exchanges')) return [];
    if (path.startsWith('/reload-sim/brands')) return [];
    if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
    if (path.startsWith('/reload-sim/wallet-balance')) return [];
    if (path.startsWith('/inventory/movements')) {
      return {
        rows: [{
          movement_id: 'm1',
          occurred_at: '2026-12-19T10:00:00Z',
          item_id: 'i1',
          item_code: 'PHN-1',
          description: 'Phone',
          movement_type: 'SALE',
          movement_label: 'Sale Out',
          tone: 'out',
          direction: 'OUT',
          quantity_delta: '-1',
          reference: 'LVT-000108',
          user: 'Admin',
          reason: '',
        }],
        total: 1,
        limit: 200,
        offset: 0,
        summary: { total_in: '0', total_out: '1', net: '-1' },
        movement_types: [{ value: 'SALE', label: 'Sale Out' }],
      };
    }
    if (path === '/admin/error-logs/stats') {
      return {
        total_unresolved: 2,
        last_24h: 2,
        last_7d: 2,
        by_source: { FRONTEND: 2, BACKEND: 0 },
        by_severity: { ERROR: 2, FATAL: 0 },
      };
    }
    if (path.startsWith('/admin/error-logs?')) {
      return {
        total: 2,
        limit: 50,
        offset: 0,
        items: [
          {
            id: 'e1',
            branch_id: 'b1',
            occurred_at: new Date().toISOString(),
            source: 'FRONTEND',
            severity: 'ERROR',
            error_type: 'TypeError',
            message: 'Duplicate boom',
            stack_trace: null,
            context_json: null,
            request_id: null,
            user_id: null,
            user_display_name: 'Admin',
            resolved: false,
            resolved_at: null,
            resolved_by: null,
            resolved_by_name: null,
            resolution_note: null,
          },
          {
            id: 'e2',
            branch_id: 'b1',
            occurred_at: new Date().toISOString(),
            source: 'FRONTEND',
            severity: 'ERROR',
            error_type: 'TypeError',
            message: 'Duplicate boom',
            stack_trace: null,
            context_json: null,
            request_id: null,
            user_id: null,
            user_display_name: 'Admin',
            resolved: false,
            resolved_at: null,
            resolved_by: null,
            resolved_by_name: null,
            resolution_note: null,
          },
        ],
      };
    }
    if (path.startsWith('/held-bills')) return [];
    if (path.startsWith('/inventory/items/search')) {
      return [{
        item_id: 'i1',
        item_code: 'CBL-1',
        description: 'USB Cable',
        sale_price: '750.00',
        stock: '5',
        is_serialized: false,
        tracking_method: 'QUANTITY_FIFO',
      }];
    }
    return [];
  });
});

afterEach(() => cleanup());

describe('Chunk 15b-2 — UI Polish Round 2', () => {
  it('Part B: restores Theme segmented control in Settings Appearance and keeps Compact mode toggle without floating icon tiles', () => {
    const { container } = render(
      <ThemeProvider>
        <ShopProvider>
          <ModalProvider>
            <SettingsPanel isAdmin={false} permissions={[]} />
          </ModalProvider>
        </ShopProvider>
      </ThemeProvider>,
    );
    expect(screen.getByRole('group', { name: 'Theme' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Compact mode/i })).toBeInTheDocument();
    expect(container.querySelectorAll('.settings-card-title .settings-symbol').length).toBe(0);
  });

  it('Part C: hides header date/time on Dashboard only and shows Cash In Hand as Rs. 0.00', async () => {
    const { rerender, container } = render(
      <ThemeProvider>
        <ShopProvider>
          <DashboardLayout
            user={{ display_name: 'Admin', role: 'ADMIN', branch_id: 'MAIN' }}
            activeKey="Dashboard"
            onNavigate={vi.fn()}
            onLogout={vi.fn()}
          >
            <HomeDashboard user={{ display_name: 'Admin', role: 'ADMIN', branch_id: 'MAIN' }} onNavigate={vi.fn()} />
          </DashboardLayout>
        </ShopProvider>
      </ThemeProvider>,
    );

    expect(container.querySelector('.header-date-pill')).toBeNull();
    expect(container.querySelector('.header-time-pill')).toBeNull();
    await waitFor(() => expect(screen.getByText('0 bills')).toBeInTheDocument());
    expect(screen.getByText('Cash In Hand').parentElement).toHaveTextContent('Rs. 0.00');
    expect(container.querySelector('.home-quick-actions-grid')).not.toBeNull();

    rerender(
      <ThemeProvider>
        <ShopProvider>
          <DashboardLayout
            user={{ display_name: 'Admin', role: 'ADMIN', branch_id: 'MAIN' }}
            activeKey="Sales"
            onNavigate={vi.fn()}
            onLogout={vi.fn()}
          >
            <div>Sales view</div>
          </DashboardLayout>
        </ShopProvider>
      </ThemeProvider>,
    );

    expect(container.querySelector('.header-date-pill')).not.toBeNull();
    expect(container.querySelector('.header-time-pill')).not.toBeNull();
  });

  it('Part D: Reload & SIM Dashboard Refresh is btn-secondary btn-sm and uses compact labels', async () => {
    render(<DashboardPanel canViewProfit canAdd onError={vi.fn()} />);
    const refreshBtn = await screen.findByRole('button', { name: 'Refresh' });
    expect(refreshBtn).toHaveClass('btn-secondary', 'btn-sm');
    expect(screen.getByText('Cash Sales')).toBeInTheDocument();
    expect(screen.getByText('Online Sales')).toBeInTheDocument();
    expect(screen.getByText('Drawer Top-ups')).toBeInTheDocument();
  });

  it('Part F: Returns header exposes primary Create Return, secondary Process Exchange and Refresh', async () => {
    render(<ReturnsWorkspace isAdmin onError={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Refresh' })).toHaveClass('btn-secondary', 'btn-sm');
    expect(screen.getByRole('button', { name: /Process Exchange/i })).toHaveClass('btn-secondary', 'btn-md');
    expect(screen.getAllByRole('button', { name: /Create Return/i })[0]).toHaveClass('btn-primary', 'btn-md');
  });

  it('Part G: POS moves + Add Item to Cart header, adds Exact button, neutral zero Change', async () => {
    const { container } = render(
      <ShopProvider>
        <ModalProvider>
          <SalesTab isAdmin onError={vi.fn()} onNavigate={vi.fn()} />
        </ModalProvider>
      </ShopProvider>,
    );
    const cartHeader = container.querySelector('.sales-cart-panel .sales-panel-header') as HTMLElement;
    await waitFor(() => expect(within(cartHeader).getByRole('button', { name: '+ Add Item' })).toBeInTheDocument());
    expect(container.querySelector('.sales-search-box input')).not.toHaveFocus();
    expect(container.querySelector('.sales-change-amount')).not.toHaveClass('is-positive');

    fireEvent.change(screen.getByPlaceholderText(/Scan barcode/i), { target: { value: 'cable' } });
    fireEvent.click(await screen.findByRole('option', { name: /USB Cable/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect(screen.getByLabelText(/Cash received/i)).toHaveValue('750.00');
  });

  it('Part H: Sales History Customer filter is neutral label, Void is ghost-danger, invoice is nowrap', async () => {
    const { container } = render(
      <ShopProvider>
        <ModalProvider>
          <SalesHistory
            isAdmin
            user={{ display_name: 'Admin', role: 'ADMIN', branch_id: 'b1' }}
            onError={vi.fn()}
            onNavigate={vi.fn()}
          />
        </ModalProvider>
      </ShopProvider>,
    );
    const label = screen.getByText('Customer filter');
    expect(label).toHaveClass('sales-filter-label');
    expect(label).not.toHaveClass('eyebrow');

    const row = await screen.findByRole('row', { name: 'View sale LVT-000108' });
    expect(within(row).getByText('LVT-000108').closest('td')).toHaveClass('col-nowrap');
    expect(within(row).getByRole('button', { name: 'Void' })).toHaveClass('btn-ghost-danger', 'btn-sm');
    expect(container.querySelector('.sales-history-actions button.btn-danger')).toBeNull();
  });

  it('Part I: Stock uses "Code or name" placeholder, btn-secondary btn-sm Refresh, and type-specific badge class', async () => {
    const { container } = render(<StockMovements onError={vi.fn()} />);
    expect(await screen.findByPlaceholderText('Code or name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveClass('btn-secondary', 'btn-sm');
    await waitFor(() => expect(container.querySelector('.movement-badge')).not.toBeNull());
    const badge = container.querySelector('.movement-badge') as HTMLElement;
    expect(badge).toHaveTextContent('Sale Out');
    expect(badge).toHaveClass('movement-type-sale');
  });

  it('Part J: Error Logs groups duplicates with 2x badge, uses ERROR=danger, FRONTEND source badge, and ghost-danger cleanup', async () => {
    render(
      <ModalProvider>
        <ErrorLogPanel onError={vi.fn()} />
      </ModalProvider>,
    );
    expect(await screen.findByText('2x')).toBeInTheDocument();
    expect(screen.getByText('ERROR')).toHaveClass('status-danger');
    expect(screen.getByText('FRONTEND')).toHaveClass('error-source-frontend');
    expect(screen.getByRole('button', { name: 'Delete Resolved Older than 30d' })).toHaveClass('btn-ghost-danger', 'btn-sm');

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(screen.getAllByText('Duplicate boom').length).toBe(3);
  });
});
