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
import { SalesHistory } from './SalesHistory';

const apiMock = vi.mocked(api);

const baseSale = {
  sale_datetime: '2026-12-17T10:30:00Z',
  customer_name: 'Alex Customer',
  customer_contact: '0770000000',
  grand_total: '950.00',
  payment_summary: 'Cash',
  cashier_name: 'Jamie Cashier',
  cashier_id: 'cashier-1',
  status: 'COMPLETED',
  is_voided: false,
  void_reason: null,
};

const sales = [
  {
    ...baseSale,
    sale_id: 'sale-1',
    invoice_no: 'INV-000101',
    item_count: 3,
    items_summary: 'Samsung M02 Display Sunlong +2 more',
    payment_methods: ['CASH'],
    return_status: 'NONE',
  },
  {
    ...baseSale,
    sale_id: 'sale-2',
    invoice_no: 'INV-000102',
    item_count: 1,
    items_summary: 'Partially Returned Item',
    payment_methods: ['CASH', 'CARD'],
    payment_summary: 'Cash + Card',
    return_status: 'PARTIAL',
  },
  {
    ...baseSale,
    sale_id: 'sale-3',
    invoice_no: 'INV-000103',
    item_count: 2,
    items_summary: 'Fully Returned Item',
    payment_methods: ['ONLINE'],
    payment_summary: 'Online',
    return_status: 'FULL',
  },
  {
    ...baseSale,
    sale_id: 'sale-4',
    invoice_no: 'INV-000104',
    item_count: 1,
    items_summary: 'Voided Item',
    payment_methods: ['CASH'],
    status: 'VOIDED',
    is_voided: true,
    return_status: 'NONE',
    void_reason: 'Wrong item rung up',
  },
  {
    ...baseSale,
    sale_id: 'sale-5',
    invoice_no: 'INV-000105',
    item_count: 2,
    items_summary: null,
    payment_methods: ['CARD'],
    payment_summary: 'Card',
    return_status: 'NONE',
  },
];

const detailFor = (invoiceNo: string, description: string) => ({
  sale_id: 'sale-1',
  invoice_no: invoiceNo,
  sale_datetime: '2026-12-17T10:30:00Z',
  grand_total: '950.00',
  version: 1,
  customer_name: 'Alex Customer',
  customer_contact: '0770000000',
  cashier_name: 'Jamie Cashier',
  payment_method_summary: 'Cash',
  lines: [{
    sale_line_id: 'line-1',
    item_id: 'item-1',
    item_code: 'DSP-1',
    description,
    quantity: '1',
    unit_price: '1000.00',
    discount: '50.00',
    final_total: '950.00',
  }],
});

function installApi() {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/permissions/mine') return [{ code: 'RETURN_CREATE' }];
    if (path.startsWith('/sales?')) return { items: sales, total: sales.length, has_more: false };
    if (path === '/sales/INV-000102') return detailFor('INV-000102', 'Partially Returned Item');
    if (path === '/sales/INV-000104') throw new Error('Sale is VOIDED; only completed sales can be returned.');
    if (path.startsWith('/sales/INV-')) return detailFor(path.split('/').pop() || 'INV-000101', 'Samsung M02 Display Sunlong');
    return {};
  });
}

function renderHistory() {
  installApi();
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
});
afterEach(() => cleanup());

describe('Chunk 13b-3b — Sales History list metadata', () => {
  it('renders items_summary from the list API and falls back to item_count only when absent', async () => {
    renderHistory();
    const activeRow = await screen.findByRole('row', { name: 'View sale INV-000101' });
    expect(within(activeRow).getByText('Samsung M02 Display Sunlong +2 more')).toBeInTheDocument();
    expect(within(activeRow).queryByText('3 items')).not.toBeInTheDocument();

    const fallbackRow = screen.getByRole('row', { name: 'View sale INV-000105' });
    expect(within(fallbackRow).getByText('2 items')).toBeInTheDocument();
  });

  it('maps return_status and void state to the correct status badge classes', async () => {
    renderHistory();
    const activeRow = await screen.findByRole('row', { name: 'View sale INV-000101' });
    const partialRow = screen.getByRole('row', { name: 'View sale INV-000102' });
    const fullRow = screen.getByRole('row', { name: 'View sale INV-000103' });
    const voidRow = screen.getByRole('row', { name: 'View sale INV-000104' });

    expect(within(activeRow).getByText('Active')).toHaveClass('sh-status-ok');
    expect(within(partialRow).getByText('Partially Returned')).toHaveClass('sh-status-partial');
    expect(within(fullRow).getByText('Fully Returned')).toHaveClass('sh-status-returned');
    expect(within(voidRow).getByText('Voided')).toHaveClass('sh-status-void');
  });

  it('shows payment_methods joined with " + " in the Payment Method badge', async () => {
    renderHistory();
    const partialRow = await screen.findByRole('row', { name: 'View sale INV-000102' });
    expect(within(partialRow).getByText('CASH + CARD')).toBeInTheDocument();
    const activeRow = screen.getByRole('row', { name: 'View sale INV-000101' });
    expect(within(activeRow).getByText('CASH')).toBeInTheDocument();
  });

  it('keeps row click opening the modal and displays return status and void reason there', async () => {
    renderHistory();
    const partialRow = await screen.findByRole('row', { name: 'View sale INV-000102' });
    fireEvent.click(partialRow);

    const detailDialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000102' });
    await waitFor(() => expect(within(detailDialog).getByText('Return Status')).toBeInTheDocument());
    expect(within(detailDialog).getAllByText('Partially Returned').length).toBeGreaterThan(0);
    expect(within(detailDialog).getByText('Partially Returned Item')).toBeInTheDocument();

    fireEvent.click(within(detailDialog).getByRole('button', { name: 'Close sale details' }));
    const voidRow = screen.getByRole('row', { name: 'View sale INV-000104' });
    fireEvent.click(voidRow);
    const voidDialog = await screen.findByRole('dialog', { name: 'Sale details for INV-000104' });
    expect(await within(voidDialog).findByText('Void reason: Wrong item rung up')).toBeInTheDocument();
  });
});
