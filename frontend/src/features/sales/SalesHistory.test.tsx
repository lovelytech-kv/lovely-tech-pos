import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});
vi.mock('../../features/settings/ShopContext', () => ({
  useShopProfile: () => ({ getShopName: () => 'Lovely Tech', getLogoDataUrl: () => null, getDeveloperPhone: () => '', profile: null }),
}));
vi.mock('../receipt/receiptTemplate', () => ({
  buildReceiptHTML: vi.fn(async () => '<html></html>'),
  loadDefaultTemplate: vi.fn(async () => ({})),
}));
vi.mock('../../lib/printHtml', () => ({ printHtml: vi.fn(async () => undefined) }));

import { api } from '../../api/client';
import { printHtml } from '../../lib/printHtml';
import { SalesHistory } from './SalesHistory';

const apiMock = vi.mocked(api);
const printMock = vi.mocked(printHtml);

const detail = {
  sale_id: 'sale-1',
  invoice_no: 'INV-000123',
  sale_datetime: '2026-12-17T10:30:00Z',
  grand_total: '950.00',
  version: 1,
  subtotal: '1000.00',
  discount_total: '50.00',
  amount_paid: '950.00',
  cash_amount: '950.00',
  card_amount: '0.00',
  online_amount: '0.00',
  balance_amount: '0.00',
  customer_name: 'Alex Customer',
  customer_contact: '0770000000',
  cashier_name: 'Jamie Cashier',
  payment_method_summary: 'Cash',
  lines: [{
    sale_line_id: 'line-1', item_id: 'item-1', item_code: 'DSP-1',
    description: 'Samsung M02 Display Sunlong', quantity: '1', unit_price: '1000.00',
    discount: '50.00', final_total: '950.00', serialized_unit_id: 'unit-1',
    warranty_type: 'DAYS', warranty_duration_value: 30, warranty_expiry_date: '2027-01-16',
  }],
};

const sale = {
  sale_id: 'sale-1', invoice_no: 'INV-000123', sale_datetime: '2026-12-17T10:30:00Z',
  customer_name: 'Alex Customer', customer_contact: '0770000000', item_count: 1,
  items_summary: 'Samsung M02 Display Sunlong', return_status: 'NONE',
  payment_methods: ['CASH'], void_reason: null,
  grand_total: '950.00', payment_summary: 'Cash', cashier_name: 'Jamie Cashier',
  cashier_id: 'cashier-1', status: 'COMPLETED', is_voided: false,
};

let isVoided = false;
function installApi(capture?: { requests: Array<[string, string]> }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    capture?.requests.push([path, init?.method || 'GET']);
    if (path === '/permissions/mine') return [{ code: 'RETURN_CREATE' }];
    if (path.startsWith('/sales?')) {
      return { items: [{ ...sale, is_voided: isVoided, status: isVoided ? 'VOIDED' : 'COMPLETED' }], total: 1, has_more: false };
    }
    if (path === '/sales/INV-000123') return detail;
    if (path === '/branch/profile') return {};
    if (path.includes('/void?') && init?.method === 'POST') {
      isVoided = true;
      return {};
    }
    return {};
  });
}

function renderHistory(capture?: { requests: Array<[string, string]> }) {
  installApi(capture);
  return render(
    <ModalProvider>
      <SalesHistory
        isAdmin
        user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'branch-1' }}
        onError={vi.fn()}
        onNavigate={vi.fn()}
      />
    </ModalProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  isVoided = false;
});
afterEach(() => cleanup());

describe('Chunk 13b-3 — Sales History redesign', () => {
  it('uses a single full-width table with no right-side detail panel or Cashier column', async () => {
    const { container } = renderHistory();
    await screen.findByText('INV-000123');

    expect(container.querySelector('.sales-history-layout')).not.toBeInTheDocument();
    expect(container.querySelector('.sales-history-full-width')).toHaveClass('sales-history-table-wrap');
    expect(screen.queryByRole('columnheader', { name: 'Cashier' })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Item Description' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Date / Time' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
  });

  it('opens the Portal detail modal on row click with customer, cashier, item, totals, payments and warranty', async () => {
    renderHistory();
    const row = await screen.findByRole('row', { name: 'View sale INV-000123' });
    fireEvent.click(row);

    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000123' });
    expect(dialog).toBeInTheDocument();
    expect((await screen.findAllByText('Alex Customer · 077 000 0000')).length).toBeGreaterThan(1);
    expect(screen.getByText('Jamie Cashier')).toBeInTheDocument();
    expect((await screen.findAllByText('Samsung M02 Display Sunlong')).length).toBeGreaterThan(1);
    expect(within(dialog).getByText('DSP-1')).toBeInTheDocument();
    expect(within(dialog).getByText('1')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Rs. 1,000.00').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Rs. 950.00').length).toBeGreaterThan(0);
    expect(screen.getByText(/Warranty: 30 DAYS/)).toBeInTheDocument();
    expect(screen.getByText('Subtotal')).toBeInTheDocument();
    expect(screen.getByText('Payments')).toBeInTheDocument();
    expect(screen.getAllByText('CASH').length).toBeGreaterThan(0);
  });

  it('keeps View, Reprint, Void and Return actions available and runs reprint, return and void flows', async () => {
    const requests: Array<[string, string]> = [];
    const onNavigate = vi.fn();
    installApi({ requests });
    render(
      <ModalProvider>
        <SalesHistory isAdmin user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'branch-1' }} onError={vi.fn()} onNavigate={onNavigate} />
      </ModalProvider>,
    );

    await screen.findByText('INV-000123');
    expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reprint' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Void' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reprint' }));
    await waitFor(() => expect(printMock).toHaveBeenCalled());
    expect(requests.some(([path]) => path === '/sales/INV-000123')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Return' }));
    expect(onNavigate).toHaveBeenCalledWith('Returns');

    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    await screen.findByRole('dialog', { name: 'Sale details for INV-000123' });
    const detailDialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000123' });
    fireEvent.click(within(detailDialog).getByRole('button', { name: /^Void$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Void Sale$/ }));
    fireEvent.change(await screen.findByPlaceholderText('Reason'), { target: { value: 'Test correction' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(await screen.findByPlaceholderText('Password'), { target: { value: 'admin-password' } });
    fireEvent.click(screen.getByRole('button', { name: /^Void Sale$/ }));

    await waitFor(() => expect(requests.some(([path, method]) => path.includes('/void?') && method === 'POST')).toBe(true));
  });

  it('BUG 54: computes subtotal/discount from lines when omitted and shows unit chip', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [{ code: 'RETURN_CREATE' }];
      if (path.startsWith('/sales?')) return { items: [sale], total: 1, has_more: false };
      if (path === '/sales/INV-000123') {
        return {
          ...detail,
          subtotal: undefined,
          discount_total: undefined,
          grand_total: '1850.00',
          cash_amount: '1000.00',
          card_amount: '850.00',
          lines: [{
            sale_line_id: 'line-1',
            item_id: 'item-1',
            item_code: 'DSP-1',
            description: 'Samsung M02 Display',
            quantity: '2',
            unit_price: '1000.00',
            discount: '150.00',
            final_total: '1850.00',
            serialized_unit_id: 'unit-1',
            serial_number: 'DSP00042',
          }],
        };
      }
      return {};
    });

    render(
      <ModalProvider>
        <SalesHistory isAdmin user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'branch-1' }} onError={vi.fn()} onNavigate={vi.fn()} />
      </ModalProvider>,
    );

    fireEvent.click(await screen.findByRole('row', { name: 'View sale INV-000123' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000123' });
    expect(within(dialog).getByText('DSP00042')).toBeInTheDocument();
    expect(within(dialog).getByText('Rs. 2000.00')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Rs. 150.00').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('CASH')).toBeInTheDocument();
    expect(within(dialog).getByText('CARD')).toBeInTheDocument();
  });

  it('BUG 54: shows explicit empty message when no line items are returned', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/permissions/mine') return [{ code: 'RETURN_CREATE' }];
      if (path.startsWith('/sales?')) return { items: [sale], total: 1, has_more: false };
      if (path === '/sales/INV-000123') return { ...detail, lines: [] };
      return {};
    });

    render(
      <ModalProvider>
        <SalesHistory isAdmin user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'branch-1' }} onError={vi.fn()} onNavigate={vi.fn()} />
      </ModalProvider>,
    );

    fireEvent.click(await screen.findByRole('row', { name: 'View sale INV-000123' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000123' });
    expect(within(dialog).getByText('No line items recorded')).toBeInTheDocument();
  });
});
