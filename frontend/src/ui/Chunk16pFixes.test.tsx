import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// @ts-expect-error node:fs is available at test runtime; the app build does not include @types/node.
import { readFileSync } from 'node:fs';
import { ModalProvider } from './modals';
import { NAV_ITEMS } from '../config/navigation';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../hooks/useMyPermissions', () => ({
  useMyPermissions: () => [
    'RETURN_CREATE',
    'SALE_CREATE',
    'REPAIR_CREATE',
    'REPAIR_UPDATE',
    'REPAIR_PAYMENT',
    'STOCK_VIEW',
    'PURCHASE_ENTRY',
    'PURCHASE_SUPPLIER_VIEW',
    'ITEM_VIEW',
  ],
}));

import { api } from '../api/client';
import { ReturnsWorkspace } from '../features/returns/ReturnsWorkspace';
import { Purchases } from '../features/purchases/Purchases';
import { UserManagement } from '../features/users/UserManagement';
import { RepairWorkspace } from '../features/repairs/RepairWorkspace';
import { StockMovements } from '../features/stock/StockMovements';
import { ShopProvider } from '../features/settings/ShopContext';
import { SalesTab } from '../features/pos/POSHome';

const apiMock = vi.mocked(api);

declare const process: { cwd(): string };
const cwd = process.cwd().replace(/\\/g, '/');
const cssPath = cwd.endsWith('/frontend') ? `${cwd}/src/styles.css` : `${cwd}/frontend/src/styles.css`;
const css = readFileSync(cssPath, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Chunk 16p — CSS & Navigation contracts', () => {
  it('excludes .purchase-line-result-item from legacy solid-accent hover selector and overrides .panel button', () => {
    expect(css).toMatch(/:not\(\.purchase-line-result-item\)/);
    expect(css).toMatch(/\.purchase-line-results\s+button\.purchase-line-result-item\s*\{[\s\S]*?background:\s*transparent/);
    expect(css).toMatch(/\.purchase-line-results\s+button\.purchase-line-result-item\s*\{[\s\S]*?color:\s*var\(--text\)/);
  });

  it('removes RepairHistory from main sidebar navigation', () => {
    expect(NAV_ITEMS.some((item) => item.key === 'RepairHistory')).toBe(false);
    expect(NAV_ITEMS.some((item) => item.key === 'Repairs')).toBe(true);
  });
});

describe('Chunk 16p — Fix 1: Returns & Exchange live 300ms debounced search', () => {
  it('live searches sales in Create Return modal without pressing Enter', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/returns?')) return { items: [], total: 0, has_more: false };
      if (path.startsWith('/exchanges')) return [];
      if (path.startsWith('/sales/exchange-search?q=INV-77')) {
        return [{
          sale_id: 's-77',
          invoice_no: 'INV-77',
          sale_datetime: '2026-12-25T10:00:00Z',
          grand_total: '4500.00',
          customer_name: 'Amal',
          customer_contact: '0771112233',
        }];
      }
      if (path === '/sales/s-77') {
        return {
          sale_id: 's-77',
          invoice_no: 'INV-77',
          grand_total: '4500.00',
          customer_name: 'Amal',
          lines: [],
        };
      }
      return [];
    });

    render(<ModalProvider><ReturnsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(screen.getAllByRole('button', { name: /Create Return/i })[0]);

    const input = await screen.findByLabelText('Completed sale ID or invoice number');
    fireEvent.change(input, { target: { value: 'INV-77' } });

    const option = await screen.findByRole('option', { name: /INV-77/i }, { timeout: 1500 });
    fireEvent.click(option);
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/sales/s-77'));
  });

  it('live searches invoices and replacement catalog in Exchange modal', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/returns?')) return { items: [], total: 0, has_more: false };
      if (path.startsWith('/exchanges')) return [];
      if (path.startsWith('/sales/exchange-search?q=Kamal')) {
        return [{
          sale_id: 's-ex-1',
          invoice_no: 'INV-EX-1',
          sale_datetime: '2026-12-25T10:00:00Z',
          grand_total: '2000.00',
          customer_name: 'Kamal',
          customer_contact: '0779998877',
        }];
      }
      if (path === '/sales/s-ex-1') {
        return {
          sale_id: 's-ex-1',
          invoice_no: 'INV-EX-1',
          grand_total: '2000.00',
          lines: [{
            sale_line_id: 'sl-1',
            item_id: 'i-1',
            item_code: 'CASE-1',
            description: 'Old Case',
            quantity: '1',
            final_total: '2000.00',
          }],
        };
      }
      if (path.startsWith('/inventory/items/search?q=Cable')) {
        return [{
          item_id: 'i-2',
          item_code: 'CBL-2',
          description: 'Fast Cable',
          sale_price: '2500.00',
          stock: 5,
          is_serialized: false,
        }];
      }
      return [];
    });

    render(<ModalProvider><ReturnsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(screen.getByRole('button', { name: /Process Exchange/i }));

    const invInput = await screen.findByLabelText('Find the original invoice');
    fireEvent.change(invInput, { target: { value: 'Kamal' } });
    const invBtn = await screen.findByRole('button', { name: /INV-EX-1/i }, { timeout: 1500 });
    fireEvent.click(invBtn);

    const qtyInput = await screen.findByLabelText('Return quantity for CASE-1');
    fireEvent.change(qtyInput, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Exchange reason'), { target: { value: 'Wrong color' } });
    fireEvent.click(screen.getByRole('button', { name: /Next: new items/i }));

    const catInput = await screen.findByLabelText('Search replacement items');
    fireEvent.change(catInput, { target: { value: 'Cable' } });
    expect(await screen.findByText(/Fast Cable/, {}, { timeout: 1500 })).toBeInTheDocument();
  });
});

describe('Chunk 16p — Fix 2: User discount limit visible & POS warning', () => {
  it('shows Discount Limit column in UserManagement for cashiers and Unlimited for admins', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/admin/users/managed')) {
        return {
          items: [
            {
              user_id: 'u-admin',
              username: 'admin',
              display_name: 'Shop Owner',
              role: 'ADMIN',
              role_id: 'r1',
              branch_id: 'b1',
              is_active: true,
              must_change_password: false,
              discount_limit_percent: 0,
              version: 1,
              created_at: null,
              last_login_at: null,
              failed_login_count: 0,
              locked_until: null,
            },
            {
              user_id: 'u-cash',
              username: 'cash1',
              display_name: 'Cashier One',
              role: 'CASHIER',
              role_id: 'r2',
              branch_id: 'b1',
              is_active: true,
              must_change_password: false,
              discount_limit_percent: 12.5,
              version: 2,
              created_at: null,
              last_login_at: null,
              failed_login_count: 0,
              locked_until: null,
            },
          ],
          total: 2,
        };
      }
      return [];
    });

    render(<ModalProvider><UserManagement isAdmin onError={vi.fn()} /></ModalProvider>);
    expect(await screen.findByRole('columnheader', { name: 'Discount Limit' })).toBeInTheDocument();
    expect(screen.getByText('Unlimited')).toBeInTheDocument();
    expect(screen.getByText('12.5%')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    expect(await screen.findByDisplayValue('Unlimited (Admin)')).toBeInTheDocument();
  });

  it('shows cashier discount limit hint and inline warning in POS SalesTab', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { discount_limit_percent: 5 };
      if (path.startsWith('/preferences/pos')) return { default_payment_method: 'CASH', default_discount_method: 'RS', invoice_auto_print: false };
      if (path.startsWith('/held-bills')) return [];
      if (path.startsWith('/inventory/items/search')) {
        return [{
          item_id: 'i1',
          item_code: 'CHG-1',
          description: 'Fast Charger',
          sale_price: '1000.00',
          stock: 10,
          is_serialized: false,
          tracking_method: 'QUANTITY_FIFO',
        }];
      }
      return [];
    });

    render(
      <ShopProvider>
        <ModalProvider>
          <SalesTab isAdmin={false} discountLimitPercent={5} onError={vi.fn()} onNavigate={vi.fn()} />
        </ModalProvider>
      </ShopProvider>,
    );
    expect(await screen.findByText('Your discount limit: 5%')).toBeInTheDocument();

    const search = screen.getByPlaceholderText(/Scan barcode/i);
    fireEvent.change(search, { target: { value: 'CHG-1' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await screen.findByText('Fast Charger');

    const discInput = screen.getByLabelText('Discount amount');
    fireEvent.change(discInput, { target: { value: '200' } });
    expect(await screen.findByText(/Exceeds your 5% discount limit/i)).toBeInTheDocument();
  });
});

describe('Chunk 16p — Fix 3 & 4: Purchases rich dropdown & Items column', () => {
  it('renders rich neutral dropdown rows and Items summary column in History', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/items/masters') return { categories: [], item_types: [] };
      if (path.startsWith('/admin/suppliers')) return [];
      if (path.startsWith('/held-bills')) return [];
      if (path.startsWith('/inventory/items/search')) {
        return [{
          item_id: 'i-dsp',
          item_code: 'DSP-01',
          description: 'Samsung A06 Display',
          category_name: 'Displays',
          stock: 4,
          sale_price: '6500.00',
          tracking_method: 'QUANTITY_FIFO',
        }];
      }
      if (path === '/purchases') {
        return [{
          purchase_id: 'p-1',
          purchase_date: '2026-12-25',
          reference_no: 'SUP-INV-999',
          supplier_id: null,
          supplier_name: 'Acme',
          status: 'COMPLETED',
          line_count: 3,
          total_quantity: 5,
          total_cost: 15000,
          pending_cost_lines: 0,
          created_by: 'Admin',
          items_summary: 'Samsung A06 Display +2 more',
          first_item_code: 'DSP-01',
          serial_numbers: [],
        }];
      }
      return [];
    });

    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Line/i }));
    const searchInput = screen.getByLabelText('Search item for this line');
    fireEvent.change(searchInput, { target: { value: 'A06' } });

    const option = await screen.findByRole('button', { name: /Samsung A06 Display/i }, { timeout: 1500 });
    expect(option).toHaveClass('purchase-line-result-item');
    expect(option).toHaveTextContent('DSP-01');
    expect(option).toHaveTextContent('Displays');
    expect(option).toHaveTextContent('Rs. 6500.00');

    // Discard line and open History
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const discardBtn = await screen.findByRole('button', { name: 'Discard' });
    fireEvent.click(discardBtn);

    expect(await screen.findByRole('columnheader', { name: 'Items' })).toBeInTheDocument();
    expect(screen.getByText('Samsung A06 Display')).toBeInTheDocument();
    expect(screen.getByText('+2 more')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Invoice ref' })).not.toBeInTheDocument();
  });
});

describe('Chunk 16p — Fix 6: Stock tab modern tables & drawer', () => {
  it('renders modern Stock by Item with expand units and Serialized Units status filter', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/inventory/movements')) {
        return { rows: [], total: 0, limit: 200, offset: 0, summary: { total_in: 0, total_out: 0, net: 0 }, movement_types: [] };
      }
      if (path.startsWith('/inventory/stock-overview')) {
        return [{
          item_id: 'ph-1',
          item_code: 'PHN-10',
          description: 'iPhone 14',
          category_name: 'Phones',
          item_kind: 'POS',
          tracking_method: 'IMEI',
          is_serialized: true,
          stock: 1,
          low_stock_threshold: 2,
          unit_total: 1,
          unit_in_stock: 1,
          unit_sold: 0,
          unit_other: 0,
          matched_serials: [],
        }];
      }
      if (path.startsWith('/inventory/items/ph-1/units')) {
        return {
          item_id: 'ph-1',
          item_code: 'PHN-10',
          description: 'iPhone 14',
          tracking_method: 'IMEI',
          total: 1,
          status_counts: { IN_STOCK: 1 },
          units: [{
            serialized_unit_id: 'u-1',
            unit_id: 'u-1',
            serial_number: '350011223344556',
            status: 'IN_STOCK',
            item_id: 'ph-1',
            item_code: 'PHN-10',
            description: 'iPhone 14',
            purchase_date: '2026-12-20',
            buy_cost: 200000,
          }],
        };
      }
      return [];
    });

    render(<ModalProvider><StockMovements isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Stock by Item' }));

    expect(await screen.findByText('iPhone 14')).toBeInTheDocument();
    expect(screen.getByText('Serialized SKUs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Units \(1\)/i }));
    expect(await screen.findByText('350011223344556')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Drawer' })).toBeInTheDocument();
  });
});

describe('Chunk 16p — Fix 5, 7, 8 & 9: Repairs redesign, modal intake, parts labels, discount & 6-tile job card', () => {
  it('hides RepairForm behind New Repair Job modal, separates Received Devices & Repair History, and sends discount_amount', async () => {
    const finalizeCalls: any[] = [];
    const onAutoOpenHandled = vi.fn();
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/repairs' && method === 'GET') {
        return [{
          repair_id: 'r-16p',
          repair_no: 'REP-000160',
          status: 'CHECKING',
          customer_name: 'Nimal',
          contact_no: '+94771110000',
          device_brand: 'Samsung',
          model: 'S24',
          date_in: '2026-12-25T10:00:00Z',
          labour_amount: '500.00',
          discount_amount: '0.00',
          final_amount: '0.00',
          total_amount: '0.00',
          outstanding: '0.00',
          version: 1,
        }];
      }
      if (path.startsWith('/repairs?scope=history')) {
        return { items: [], total: 0, limit: 50, offset: 0, has_more: false };
      }
      if (path === '/repairs/r-16p' && method === 'GET') {
        return {
          repair_id: 'r-16p',
          repair_no: 'REP-000160',
          status: 'CHECKING',
          version: 1,
          customer_name: 'Nimal',
          contact_no: '+94771110000',
          device_brand: 'Samsung',
          model: 'S24',
          date_in: '2026-12-25T10:00:00Z',
          labour_amount: '500.00',
          discount_amount: '0.00',
          final_amount: '2500.00',
          total_amount: '2500.00',
          advance_paid: '0.00',
          outstanding: '2500.00',
          parts: [{
            id: 'p1',
            item_id: 'i1',
            item_code: 'LCD-S24',
            description: 'S24 Display',
            quantity: '1',
            charge_amount: '2000.00',
            fifo_cost: '1000.00',
            status: 'USED',
          }],
          payments: [],
        };
      }
      if (path === '/repairs/r-16p/timeline') return [];
      if (path === '/repairs/r-16p/finalize' && method === 'POST') {
        finalizeCalls.push(JSON.parse(String(init?.body)));
        return { repair_id: 'r-16p' };
      }
      if (path === '/repairs/r-16p/status' && method === 'POST') {
        return { repair_id: 'r-16p', status: 'READY' };
      }
      return [];
    });

    render(
      <ModalProvider>
        <RepairWorkspace isAdmin onError={vi.fn()} onAutoOpenHandled={onAutoOpenHandled} />
      </ModalProvider>,
    );

    await screen.findByText('REP-000160');
    // Repair form is NOT permanently visible on the tab body
    expect(screen.queryByLabelText('Device Brand')).not.toBeInTheDocument();
    // Prominent action buttons + view tabs exist
    expect(screen.getByRole('button', { name: 'Quick Repair' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Repair Job' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Received Devices/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Repair History/i })).toBeInTheDocument();

    // Opening New Repair Job shows RepairForm inside modal
    fireEvent.click(screen.getByRole('button', { name: 'New Repair Job' }));
    const intakeDialog = await screen.findByRole('dialog', { name: 'New Repair Job' });
    expect(within(intakeDialog).getByLabelText('Device Brand')).toBeInTheDocument();
    fireEvent.click(within(intakeDialog).getByRole('button', { name: 'Close new repair job' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Repair Job' })).not.toBeInTheDocument());

    // Open Job Card drawer
    fireEvent.click(screen.getByText('REP-000160').closest('button')!);
    const drawer = await screen.findByRole('dialog', { name: 'Repair REP-000160' });

    // 6-tile KPI strip labels
    for (const label of ['Parts', 'Labour', 'Discount', 'Final', 'Paid', 'Outstanding']) {
      expect(within(drawer).getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
    // Parts row visible labels
    expect(within(drawer).getByText('Customer price (Rs.)')).toBeInTheDocument();
    expect(within(drawer).getByText('Qty')).toBeInTheDocument();
    expect(within(drawer).getByText('Part note')).toBeInTheDocument();

    // Repair discount reduces auto final = Parts (2000) + Labour (500) - Discount (300) = 2200
    fireEvent.change(within(drawer).getByLabelText('Final repair amount'), { target: { value: '' } });
    fireEvent.change(within(drawer).getByLabelText('Repair discount'), { target: { value: '300' } });
    expect(drawer).toHaveTextContent('2200.00');

    fireEvent.click(within(drawer).getByRole('button', { name: 'Repair Complete' }));
    await waitFor(() => expect(finalizeCalls).toHaveLength(1));
    expect(finalizeCalls[0].discount_amount).toBe('300.00');
    expect(finalizeCalls[0].final_amount).toBe('2200.00');

    // Switch to Repair History tab inside Repairs
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close repair details' }));
    fireEvent.click(screen.getByRole('tab', { name: /Repair History/i }));
    expect(await screen.findByPlaceholderText(/Search invoice ref, repair no/i)).toBeInTheDocument();
  });
});
