import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// @ts-expect-error node:fs is available at test runtime; the app build does not include @types/node.
import { readFileSync } from 'node:fs';

declare const process: { cwd(): string };
const _cwd = process.cwd().replace(/\\/g, '/');
const _cssPath = _cwd.endsWith('/frontend') ? `${_cwd}/src/styles.css` : `${_cwd}/frontend/src/styles.css`;
const stylesCss = readFileSync(_cssPath, 'utf8');
import { ModalProvider } from './modals';
import { formatCurrency, formatQty } from '../services/money';
import { formatDateTimeLocal } from '../utils/date';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: vi.fn(), apiBlob: vi.fn() };
});

import { ShopProvider } from '../features/settings/ShopContext';
import { api } from '../api/client';
import { Purchases } from '../features/purchases/Purchases';
import { SalesHistory } from '../features/sales/SalesHistory';
import { WarrantyWorkspace } from '../features/warranty/WarrantyWorkspace';
import { ItemsWorkspace } from '../features/items/ItemsWorkspace';
import { CustomersTab, ReportsTab } from '../features/pos/POSHome';
import { DayEnd } from '../features/finance/DayEnd';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Chunk 16b — Part A: quantity & currency formatting helpers', () => {
  it('strips trailing zeros from numeric(18,3) quantities', () => {
    expect(formatQty('10.000')).toBe('10');
    expect(formatQty('2.500')).toBe('2.5');
    expect(formatQty('0.000')).toBe('0');
    expect(formatQty('1.250')).toBe('1.25');
    expect(formatQty('3.125')).toBe('3.125');
    expect(formatQty(3)).toBe('3');
    expect(formatQty(-4)).toBe('-4');
    expect(formatQty(null)).toBe('0');
    expect(formatQty('')).toBe('0');
  });

  it('formats currency with thousands separators', () => {
    expect(formatCurrency(2400)).toBe('Rs. 2,400.00');
    expect(formatCurrency('12345.5')).toBe('Rs. 12,345.50');
  });

  it('formats ISO datetime with microseconds into shop-local label without T or microseconds', () => {
    const out = formatDateTimeLocal('2026-12-19T17:40:05.885028+05:30');
    expect(out).not.toContain('T');
    expect(out).not.toContain('885028');
    expect(out).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} (AM|PM)/);
  });
});

describe('Chunk 16b — Part A & I: Purchases qty format, placeholder, header hierarchy', () => {
  it('shows "3 qty" instead of "3.00 qty", shortened placeholder, and clean status badge', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [{ code: 'PURCHASE_ENTRY' }];
      if (path.startsWith('/held-bills')) return [];
      if (path === '/items/masters') return { categories: [], item_types: [] };
      if (path.startsWith('/purchases')) {
        return [{
          purchase_id: 'pur-1',
          purchase_date: '2026-12-19',
          reference_no: 'INV-100',
          supplier_id: null,
          supplier_name: 'Acme',
          status: 'PENDING',
          line_count: 2,
          total_quantity: '3.000',
          total_cost: null,
          pending_cost_lines: 1,
          created_by: 'KV',
        }];
      }
      return [];
    });

    render(
      <ModalProvider>
        <Purchases isAdmin={false} onError={vi.fn()} initialStatusFilter="PENDING" />
      </ModalProvider>,
    );

    expect(await screen.findByText('2 · 3 qty')).toBeInTheDocument();
    expect(screen.queryByText('3.00 qty')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search invoice, item...')).toBeInTheDocument();
    expect(screen.getByText('Awaiting admin review')).toHaveClass('status-badge', 'status-warning');
    expect(screen.getByRole('button', { name: 'New Purchase' })).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'History' })).toHaveClass('btn-secondary');
  });
});

describe('Chunk 16b — Part B: Sale detail modal renders item names and formatted qty', () => {
  it('shows real item description, formatted qty, serial chip, and warranty in detail modal', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [{ code: 'SALE_CREATE' }, { code: 'RETURN_CREATE' }];
      if (path.startsWith('/sales?')) {
        return {
          items: [{
            sale_id: 's-1',
            invoice_no: 'LVT-000108',
            sale_datetime: '2026-12-19T17:40:05.885028+05:30',
            customer_name: 'Nimal',
            customer_contact: '0771234567',
            item_count: 1,
            items_summary: 'MICRO SDHC CARD READER',
            grand_total: '2400.00',
            payment_summary: 'Cash',
            payment_methods: ['CASH'],
            cashier_name: 'KV',
            cashier_id: 'u-1',
            status: 'COMPLETED',
            is_voided: false,
          }],
          total: 1,
          has_more: false,
        };
      }
      if (path === '/sales/LVT-000108') {
        return {
          sale_id: 's-1',
          invoice_no: 'LVT-000108',
          sale_datetime: '2026-12-19T17:40:05.885028+05:30',
          subtotal: '2400.00',
          discount_total: '0.00',
          grand_total: '2400.00',
          cash_amount: '2400.00',
          version: 1,
          lines: [{
            sale_line_id: 'sl-1',
            item_id: 'i-1',
            item_code: 'LVT0301',
            description: 'MICRO SDHC CARD READER',
            item_description: 'MICRO SDHC CARD READER',
            quantity: '2.000',
            unit_price: '1200.00',
            discount: '0.00',
            final_total: '2400.00',
            serial_number: 'SN-12345',
            warranty_type: 'MONTHS',
            warranty_duration_value: 6,
            warranty_expiry_date: '2027-06-19',
          }],
        };
      }
      return [];
    });

    render(
      <ShopProvider>
        <ModalProvider>
          <SalesHistory
            isAdmin
            onError={vi.fn()}
            onNavigate={vi.fn()}
            user={{ display_name: 'Admin', role: 'ADMIN', branch_id: 'b-1' }}
          />
        </ModalProvider>
      </ShopProvider>,
    );

    fireEvent.click(await screen.findByText('LVT-000108'));
    const dialog = await screen.findByRole('dialog', { name: /Sale details for LVT-000108/i });
    expect(await within(dialog).findByText('MICRO SDHC CARD READER')).toBeInTheDocument();
    expect(within(dialog).getByText('LVT0301')).toBeInTheDocument();
    expect(within(dialog).getByText('2')).toBeInTheDocument();
    expect(within(dialog).queryByText('2.000')).not.toBeInTheDocument();
    expect(within(dialog).getByText('SN-12345')).toBeInTheDocument();
  });
});

describe('Chunk 16b — Part C: Mojibake prevention in badges and CSS', () => {
  it('renders clean Checking only badge in WarrantyWorkspace', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/warranty/list') {
        return [{
          warranty_id: 'w-1',
          warranty_no: 'WRN-001',
          item_id: 'i-1',
          item_code: 'ITM001',
          description: 'Power Bank',
          warranty_type: 'CHECKING ONLY',
          start_date: '2026-12-19',
          status: 'CHECKING_ONLY',
        }];
      }
      if (path === '/warranty/claims') return [];
      return [];
    });

    render(
      <ModalProvider>
        <WarrantyWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    const badge = await screen.findByText('Checking only', { selector: '.status-badge' });
    expect(badge.textContent).toBe('Checking only');
    expect(badge.textContent).not.toContain('â');
  });

  it('uses pure-CSS dots for status-badge and movement-badge with no non-ASCII bullet', () => {
    expect(stylesCss).not.toContain('content: "●"');
    expect(stylesCss).not.toContain('content:"●"');
    expect(stylesCss).not.toContain('\ufffd');
    expect(stylesCss).not.toContain('â€');
  });
});

describe('Chunk 16b — Part D: Reports Completed Sales structured table', () => {
  it('renders structured table rows with formatted date/time and currency (no raw ISO)', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/reports/sales-summary') return { sales_total: '2400.00', sales_count: 1, cash_total: '2400.00', card_total: '0', online_total: '0' };
      if (path === '/reports/comparison') return { current: { sales_total: 2400, sales_count: 1 }, previous: { sales_total: 0, sales_count: 0 } };
      if (path === '/reports/sales') {
        return [{
          sale_id: 's-1',
          invoice_no: 'LVT-000108',
          sale_datetime: '2026-12-19T17:40:05.885028+05:30',
          cashier_name: 'KV',
          grand_total: '2400',
        }];
      }
      if (path === '/reports/cashiers') return [];
      return [];
    });

    render(
      <ModalProvider>
        <ReportsTab isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    const heading = await screen.findByRole('heading', { name: 'Completed Sales' });
    const panel = heading.closest('.panel') as HTMLElement;
    const table = panel.querySelector('table.report-table');
    expect(table).not.toBeNull();
    expect(within(panel).getByText('LVT-000108')).toBeInTheDocument();
    expect(within(panel).getByText('KV')).toBeInTheDocument();
    expect(within(panel).getByText('Rs. 2,400.00')).toBeInTheDocument();
    expect(panel.textContent).not.toContain('2026-12-19T17:40:05');
    expect(panel.textContent).not.toContain('885028');
  });
});

describe('Chunk 16b — Part E & F: Items list view styling and permission gating', () => {
  function mockItemsApi(perms: string[]) {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return perms.map((code) => ({ code }));
      if (path.startsWith('/items/admin-list?kind=POS')) {
        return [{
          item_id: 'item-1',
          item_code: 'LVT0301',
          description: 'MICRO SDHC CARD READER',
          brand: null,
          model: null,
          compatible_models: null,
          category_id: 'cat-1',
          item_type_id: null,
          item_kind: 'POS',
          tracking_method: 'QUANTITY_FIFO',
          compatibility_mode: null,
          brand_id: null,
          brand_name: null,
          model_id: null,
          model_name: null,
          item_compatibility: [],
          master_sale_price: '450.00',
          low_stock_threshold: 5,
          version: 1,
          is_active: true,
          barcodes: [],
          warranty_default: null,
        }];
      }
      if (path.startsWith('/items/admin-list')) return [];
      if (path === '/items/masters') return { categories: [{ id: 'cat-1', name: 'Accessories', parent_id: null }], item_types: [] };
      if (path === '/inventory/summary') return [{ item_id: 'item-1', stock: '10.000' }];
      if (path.startsWith('/brands')) return [];
      if (path.startsWith('/phone-models')) return [];
      return [];
    });
  }

  it('Part E: list view row does not use solid accent button background rule', async () => {
    mockItemsApi(['ITEM_VIEW']);
    expect(stylesCss).toContain('.panel .items-list-row .items-list-main');
    expect(stylesCss).toContain('background: transparent');

    const { container } = render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('MICRO SDHC CARD READER');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const row = container.querySelector('.items-list-row');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('10 in stock')).toBeInTheDocument();
    expect(within(row as HTMLElement).queryByText('10.000 in stock')).not.toBeInTheDocument();
  });

  it('Part F: hides item management buttons when cashier lacks permissions', async () => {
    mockItemsApi(['ITEM_VIEW']);
    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );
    await screen.findByText('MICRO SDHC CARD READER');
    expect(screen.queryByRole('button', { name: /Manage Categories & Types/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage Brands & Models/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Item/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
  });

  it('Part F: shows category and brand buttons when cashier holds ITEM_CATEGORY_MANAGE', async () => {
    mockItemsApi(['ITEM_VIEW', 'ITEM_CATEGORY_MANAGE']);
    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );
    await screen.findByText('MICRO SDHC CARD READER');
    expect(screen.getByRole('button', { name: /Manage Categories & Types/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manage Brands & Models/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Item/i })).not.toBeInTheDocument();
  });
});

describe('Chunk 16b — Part G: Customers tab auto-load and polish', () => {
  it('auto-loads customers on mount, removes redundant Search button, shows disabled hint', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/customers?q=')) {
        return [{ customer_id: 'c-1', name: 'Amal', contact_no: '0770001111', version: 1 }];
      }
      return [];
    });

    render(
      <ModalProvider>
        <CustomersTab onError={vi.fn()} />
      </ModalProvider>,
    );

    expect(await screen.findByText('Amal')).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith('/customers?q=&limit=50', expect.anything());
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create Customer' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ New Customer' }));
    expect(screen.getByRole('button', { name: 'Create Customer' })).toBeDisabled();
    expect(screen.getByText(/Enter a name or contact number to enable Create Customer/i)).toBeInTheDocument();
  });
});

describe('Chunk 16b — Part H: Cash / Day friendly status and drill retry button', () => {
  it('displays Not Started instead of NOT_STARTED and renders Run drill button for admin', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/day/status') return { status: 'NOT_STARTED', expected_cash: 0, business_date: '2026-12-20' };
      if (path === '/backup/status') {
        return {
          status: 'HEALTHY',
          last_drill: { status: 'FAIL', timestamp: '2026-12-19T12:00:00+05:30', duration_seconds: 2.3 },
        };
      }
      return {};
    });

    render(
      <ModalProvider>
        <DayEnd isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Not Started')).toBeInTheDocument();
    });
    expect(screen.queryByText('NOT_STARTED')).not.toBeInTheDocument();
    expect(screen.getByText('Fail')).toHaveClass('status-badge', 'status-danger');
    expect(screen.getByRole('button', { name: 'Run drill' })).toBeInTheDocument();
  });
});
