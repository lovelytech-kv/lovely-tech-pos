import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from './modals';
import { ShopProvider } from '../features/settings/ShopContext';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: vi.fn(), apiBlob: vi.fn() };
});
vi.mock('../lib/printHtml', () => ({ printHtml: vi.fn(async () => undefined) }));
vi.mock('../features/receipt/receiptTemplate', () => ({
  buildReceiptHTML: vi.fn(async () => '<html></html>'),
  loadDefaultTemplate: vi.fn(async () => ({})),
}));

import { api, ApiError } from '../api/client';
import { WarrantyWorkspace } from '../features/warranty/WarrantyWorkspace';
import { SalesHistory } from '../features/sales/SalesHistory';
import { ReturnsWorkspace } from '../features/returns/ReturnsWorkspace';
import { DayEnd } from '../features/finance/DayEnd';
import { RepairForm } from '../features/repairs/RepairForm';
import { ReportsTab } from '../features/pos/POSHome';
import { RolePermissionsManager } from '../features/users/RolePermissionsManager';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Chunk 16c — Part A: Warranty card button hierarchy', () => {
  it('uses btn-secondary btn-sm on card Create Claim, btn-ghost btn-sm on View Details, and keeps panel primary intact', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/warranty/list') {
        return [
          {
            warranty_id: 'w-1',
            warranty_no: 'WAR-000101',
            item_id: 'item-1',
            item_code: 'ITM-1',
            description: 'Display',
            customer_name: 'Amal',
            contact_no: '0771234567',
            warranty_type: 'DAYS',
            duration_value: 30,
            start_date: '2026-12-01',
            expiry_date: '2026-12-31',
            status: 'ACTIVE',
          },
        ];
      }
      if (path === '/warranty/claims') return [];
      return {};
    });

    const { container: _container } = render(
      <ModalProvider>
        <WarrantyWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('WAR-000101');
    const card = screen.getByText('WAR-000101').closest('article') as HTMLElement;
    const cardClaimBtn = within(card).getByRole('button', { name: 'Create Claim' });
    const cardDetailsBtn = within(card).getByRole('button', { name: 'View Details' });
    expect(cardClaimBtn).toHaveClass('btn-secondary', 'btn-sm');
    expect(cardClaimBtn).not.toHaveClass('btn-primary');
    expect(cardDetailsBtn).toHaveClass('btn-ghost', 'btn-sm');

    const cardRefreshButtons = screen.getAllByRole('button', { name: 'Refresh' });
    for (const btn of cardRefreshButtons) {
      expect(btn).toHaveClass('btn-secondary', 'btn-sm');
    }

    // Chunk 16f: claims live in their own full-width tab and manual claim opens a modal.
    fireEvent.click(screen.getByRole('tab', { name: /Claims History/i }));
    const claimsPrimary = screen.getByRole('button', { name: /Create a claim without a warranty card/i });
    expect(claimsPrimary).toHaveClass('btn-primary');
    fireEvent.click(claimsPrimary);
    const manualDialog = screen.getByRole('dialog', { name: 'Create a claim without a warranty card' });
    expect(within(manualDialog).getByRole('button', { name: 'Create Warranty Claim' })).toHaveClass('btn-primary');
  });
});

describe('Chunk 16c — Part B: Sale detail modal payments clarity, date format, and 403 message', () => {
  const baseSale = {
    sale_id: 'sale-1',
    invoice_no: 'INV-007340',
    sale_datetime: '2026-12-18T10:03:00+05:30',
    customer_name: 'Nimal',
    customer_contact: '0771112223',
    item_count: 1,
    items_summary: 'Tempered Glass',
    grand_total: '7340.00',
    payment_summary: 'Cash',
    payment_methods: ['CASH'],
    cashier_name: 'Cashier One',
    cashier_id: 'c-1',
    status: 'COMPLETED',
    is_voided: false,
    return_status: 'NONE',
  };

  it('shows Cash (tendered), Change, Net paid with commas and date without seconds', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [];
      if (path.startsWith('/sales?')) return { items: [baseSale], total: 1, has_more: false };
      if (path === '/sales/INV-007340') {
        return {
          ...baseSale,
          version: 1,
          subtotal: '7340.00',
          discount_total: '0.00',
          amount_paid: '7340.00',
          tendered_amount: '7500.00',
          cash_amount: '7500.00',
          card_amount: '0.00',
          online_amount: '0.00',
          balance_amount: '160.00',
          lines: [
            {
              sale_line_id: 'line-1',
              item_id: 'i-1',
              item_code: 'TG-1',
              description: 'Tempered Glass',
              quantity: '1.000',
              unit_price: '7340.00',
              discount: '0.00',
              final_total: '7340.00',
            },
          ],
        };
      }
      return {};
    });

    render(
      <ShopProvider>
        <ModalProvider>
          <SalesHistory
            isAdmin={false}
            user={{ display_name: 'Cashier One', role: 'CASHIER', branch_id: 'b-1' }}
            onError={vi.fn()}
            onNavigate={vi.fn()}
          />
        </ModalProvider>
      </ShopProvider>,
    );

    fireEvent.click(await screen.findByRole('row', { name: 'View sale INV-007340' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-007340' });

    // Formatted without seconds ("18 Dec 2026, 10:03 AM").
    expect(within(dialog).getByText(/18 Dec 2026/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/:\d{2}:\d{2}/)).not.toBeInTheDocument();

    expect(within(dialog).getByText('Cash (tendered)')).toBeInTheDocument();
    expect(within(dialog).getByText('Rs. 7,500.00')).toBeInTheDocument();
    expect(within(dialog).getByText('Change')).toBeInTheDocument();
    expect(within(dialog).getByText('Rs. 160.00')).toBeInTheDocument();
    expect(within(dialog).getByText('Net paid')).toBeInTheDocument();
    const payments = dialog.querySelector('.sales-payment-breakdown') as HTMLElement;
    expect(within(payments).getByText('Rs. 7,340.00')).toBeInTheDocument();
  });

  it('shows Paid label when only net amount is stored (no unreconciled tender)', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [];
      if (path.startsWith('/sales?')) return { items: [baseSale], total: 1, has_more: false };
      if (path === '/sales/INV-007340') {
        return {
          ...baseSale,
          version: 1,
          subtotal: '7340.00',
          discount_total: '0.00',
          amount_paid: '7340.00',
          tendered_amount: '7340.00',
          cash_amount: '7340.00',
          card_amount: '0.00',
          online_amount: '0.00',
          balance_amount: '0.00',
          lines: [],
        };
      }
      return {};
    });

    render(
      <ShopProvider>
        <ModalProvider>
          <SalesHistory
            isAdmin={false}
            user={{ display_name: 'Cashier One', role: 'CASHIER', branch_id: 'b-1' }}
            onError={vi.fn()}
            onNavigate={vi.fn()}
          />
        </ModalProvider>
      </ShopProvider>,
    );

    fireEvent.click(await screen.findByRole('row', { name: 'View sale INV-007340' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-007340' });
    expect(within(dialog).getByText('Paid')).toBeInTheDocument();
    expect(within(dialog).queryByText('Cash (tendered)')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Change')).not.toBeInTheDocument();
  });

  it('shows explicit permission message when GET /sales/{id} returns 403', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [];
      if (path.startsWith('/sales?')) return { items: [baseSale], total: 1, has_more: false };
      if (path === '/sales/INV-007340') {
        throw new ApiError('Permission required: RETURN_CREATE', 403);
      }
      return {};
    });

    render(
      <ShopProvider>
        <ModalProvider>
          <SalesHistory
            isAdmin={false}
            user={{ display_name: 'Cashier One', role: 'CASHIER', branch_id: 'b-1' }}
            onError={vi.fn()}
            onNavigate={vi.fn()}
          />
        </ModalProvider>
      </ShopProvider>,
    );

    fireEvent.click(await screen.findByRole('row', { name: 'View sale INV-007340' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-007340' });
    expect(within(dialog).getByText(/You do not have permission to view this sale detail/i)).toBeInTheDocument();
    expect(within(dialog).queryByText('No line items recorded')).not.toBeInTheDocument();
  });
});

describe('Chunk 16g — Part D: Redesigned Returns workspace list, drawer & create modal', () => {
  it('renders KPI strip, filter toolbar, returns table, detail drawer with refund form, and create return modal', async () => {
    const returnRow = {
      return_id: 'ret-1',
      return_no: 'RET-000001',
      entry_type: 'RETURN',
      exchange_no: null,
      return_datetime: '2026-12-20T10:15:00+05:30',
      original_sale_id: 'sale-1',
      invoice_no: 'INV-000123',
      customer_name: 'Nimal Perera',
      customer_contact: '0771234567',
      cashier_name: 'Admin User',
      item_count: 1,
      items_summary: 'Samsung A15 Display',
      refund_total: '1500.00',
      return_charge: '0.00',
      paid_total: '500.00',
      remaining_refund: '1000.00',
      refund_status: 'PARTIAL',
      refund_methods: ['CASH'],
      status: 'COMPLETED',
      reason: 'Defective touch',
    };
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [{ code: 'RETURN_CREATE' }];
      if (path.startsWith('/returns?')) {
        return {
          items: [returnRow],
          total: 1,
          has_more: false,
          summary: {
            total_count: 1,
            return_count: 1,
            exchange_count: 0,
            total_refunded: '1500.00',
            pending_refund: '1000.00',
          },
        };
      }
      if (path === '/returns/ret-1') {
        return {
          ...returnRow,
          lines: [
            {
              return_line_id: 'rl-1',
              item_id: 'item-1',
              item_code: 'DSP-A15',
              description: 'Samsung A15 Display',
              quantity: '1',
              refund_amount: '1500.00',
              condition: 'DAMAGED',
            },
          ],
        };
      }
      if (path === '/returns/ret-1/refund-payments') {
        return [
          {
            payment_id: 'rp-1',
            payment_method: 'CASH',
            amount: '500.00',
            payment_datetime: '2026-12-20T10:20:00+05:30',
            reference: 'Initial cash',
          },
        ];
      }
      if (path.startsWith('/exchanges')) return [];
      return {};
    });

    render(<ReturnsWorkspace isAdmin onError={vi.fn()} />);

    expect(await screen.findByRole('button', { name: /Create Return/i })).toHaveClass('btn-primary', 'btn-md');
    expect(screen.getByRole('button', { name: /Process Exchange/i })).toHaveClass('btn-secondary', 'btn-md');
    expect(screen.getByRole('button', { name: /Refresh/i })).toHaveClass('btn-secondary', 'btn-sm');
    expect(await screen.findByText('RET-000001')).toBeInTheDocument();
    expect(screen.getByText('INV-000123')).toBeInTheDocument();
    const retRow = screen.getByRole('row', { name: 'View return RET-000001' });
    expect(within(retRow).getByText('Partial')).toBeInTheDocument();

    // Open detail drawer on row click
    fireEvent.click(screen.getByRole('row', { name: 'View return RET-000001' }));
    const drawer = await screen.findByRole('dialog', { name: 'Return details for RET-000001' });
    expect(within(drawer).getByText('Samsung A15 Display')).toBeInTheDocument();
    expect(within(drawer).getByText('Defective touch')).toBeInTheDocument();
    expect(within(drawer).getByText('Damaged')).toBeInTheDocument();
    expect(within(drawer).getByText('Admin User')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Record Refund Payment' })).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close return details' }));

    // Open create return modal
    fireEvent.click(screen.getByRole('button', { name: /Create Return/i }));
    const createDialog = await screen.findByRole('dialog', { name: 'Create Return' });
    expect(within(createDialog).getByRole('button', { name: 'Find Sale' })).toHaveClass('btn-primary', 'btn-md');
    expect(within(createDialog).getByRole('button', { name: 'Reset form' })).toHaveClass('btn-secondary', 'btn-sm');
  });
});

describe('Chunk 16c — Part E: Reports Completed Sales pagination', () => {
  it('paginates 108 rows at 25 per page with accurate counts and page switching', async () => {
    const mockRows = Array.from({ length: 108 }, (_, i) => ({
      sale_id: `s-${i + 1}`,
      invoice_no: `INV-${String(i + 1).padStart(6, '0')}`,
      sale_datetime: '2026-12-19T10:00:00+05:30',
      cashier_name: 'Admin',
      grand_total: '1000.00',
    }));

    apiMock.mockImplementation(async (path: string) => {
      if (path === '/reports/sales-summary') return { sales_total: '108000.00', sales_count: 108 };
      if (path === '/reports/comparison') {
        return {
          current: { sales_total: '108000.00', sales_count: 108 },
          previous: { sales_total: '90000.00', sales_count: 90 },
        };
      }
      if (path === '/reports/sales') return mockRows;
      if (path === '/reports/cashiers') return [];
      return [];
    });

    render(<ReportsTab isAdmin onError={vi.fn()} />);

    expect(await screen.findByText('108 rows')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–25 of 108 rows')).toBeInTheDocument();
    expect(screen.getByText('INV-000001')).toBeInTheDocument();
    expect(screen.queryByText('INV-000026')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Showing 26–50 of 108 rows')).toBeInTheDocument();
    expect(screen.getByText('INV-000026')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '50' } });
    expect(screen.getByText('Showing 1–50 of 108 rows')).toBeInTheDocument();
  });
});

describe('Chunk 16c — Part F: Cash / Day inline denomination rows', () => {
  it('omits "× Rs. 0" when count is 0 and computes inline subtotal and total', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/day/status') return { status: 'NOT_STARTED', expected_cash: 0, business_date: '2026-12-20' };
      if (path === '/backup/status') return { status: 'HEALTHY', last_drill: { status: 'NEVER' } };
      return {};
    });

    render(
      <ModalProvider>
        <DayEnd isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    const input5000 = await screen.findByLabelText('Rs. 5000 count');
    expect(screen.queryByText(/× Rs\. 0/)).not.toBeInTheDocument();

    fireEvent.change(input5000, { target: { value: '3' } });
    expect(screen.getAllByText('Rs. 15,000.00').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Chunk 16c — Part G: New Repair Job form layout & fields', () => {
  it('renders all 12 fields inside the structured repair-form-grid', () => {
    const { container } = render(<RepairForm onError={vi.fn()} />);
    expect(container.querySelector('.repair-form-grid')).toBeInTheDocument();
    expect(container.querySelectorAll('.repair-form-section-title').length).toBe(2);

    expect(screen.getByLabelText('Device Brand')).toBeInTheDocument();
    expect(screen.getByLabelText('Model')).toBeInTheDocument();
    expect(screen.getByLabelText('IMEI / Serial (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Customer Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Contact No.')).toBeInTheDocument();
    expect(screen.getByLabelText('Given Accessories')).toBeInTheDocument();
    expect(screen.getByLabelText('Estimate (Rs)')).toBeInTheDocument();
    expect(screen.getByLabelText('Manual Invoice Ref (optional)')).toBeInTheDocument();
    expect(screen.queryByLabelText('Warranty Period')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Reported Fault')).toBeInTheDocument();
    expect(screen.getByLabelText('Advance Payment (Rs)')).toBeInTheDocument();
    expect(screen.getByLabelText('Advance Method')).toBeInTheDocument();
    expect(screen.getByLabelText('Special Note')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Repair Job' })).toHaveClass('btn-primary', 'btn-md');
    expect(screen.getByRole('button', { name: 'Clear' })).toHaveClass('btn-secondary', 'btn-md');
  });
});

describe('Chunk 16c — Part H: Manage Roles sticky footer and group select-all verification', () => {
  it('renders sticky footer with Save Permissions + Close and group select-all checkboxes', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/admin/roles') {
        return [{ role_id: 'r-cashier', code: 'CASHIER', name: 'Cashier', permissions: ['ITEM_VIEW'] }];
      }
      if (path === '/admin/permissions') {
        return [
          { code: 'ITEM_VIEW', name: 'View Items', description: 'View items' },
          { code: 'ITEM_CATEGORY_MANAGE', name: 'Manage Categories & Brands', description: 'Manage categories' },
        ];
      }
      return [];
    });

    render(
      <ModalProvider>
        <RolePermissionsManager onClose={vi.fn()} />
      </ModalProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Manage roles' });
    await within(dialog).findByText('Manage Categories & Brands');
    const footer = dialog.querySelector('.role-permissions-footer') as HTMLElement | null;
    expect(footer).toBeInTheDocument();
    expect(within(footer as HTMLElement).getByRole('button', { name: 'Save Permissions' })).toHaveClass('btn-primary', 'btn-md');
    expect(within(footer as HTMLElement).getByRole('button', { name: 'Close' })).toHaveClass('btn-ghost', 'btn-md');
    expect(within(dialog).getByLabelText('Select all Item permissions')).toBeInTheDocument();
  });
});
