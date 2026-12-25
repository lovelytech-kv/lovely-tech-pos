import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../settings/ShopContext', () => ({
  useShopProfile: () => ({
    profile: null,
    loading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
    getShopName: () => 'Test Shop',
    getLogoDataUrl: () => null,
    getDeveloperPhone: () => '',
  }),
}));

import { api } from '../../api/client';
import { SalesTab } from './POSHome';

const apiMock = vi.mocked(api);

const itemA = {
  item_id: 'item-a',
  item_code: 'DISP-1',
  description: 'Samsung M02 Display',
  sale_price: '1000.00',
  stock: '5',
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
};

const itemB = {
  item_id: 'item-b',
  item_code: 'PROT-1',
  description: 'Screen Protector',
  sale_price: '500.00',
  stock: '12',
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
};

const sampleCustomers = [
  { customer_id: 'cust-1', name: 'Sunil Perera', contact_no: '0771234567' },
  { customer_id: 'cust-2', name: 'Nimal Silva', contact_no: '0779876543' },
];

type MockOpts = {
  prefs?: {
    default_discount_method: 'RS' | 'PERCENT' | 'BOTH';
    invoice_auto_print: boolean;
    default_payment_method: 'CASH' | 'CARD' | 'ONLINE';
  };
  salesOut?: any[];
  customerPosts?: any[];
};

function installApi(opts: MockOpts = {}) {
  const prefs = opts.prefs ?? {
    default_discount_method: 'RS',
    invoice_auto_print: false,
    default_payment_method: 'CASH',
  };
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/preferences/pos') return prefs;
    if (path === '/permissions/mine') return [{ code: 'SALE_CREATE', name: 'SALE_CREATE' }];
    if (path.startsWith('/held-bills?')) return [];
    if (path.startsWith('/inventory/serialized/search')) return [];
    if (path.startsWith('/inventory/items/search')) {
      const q = (new URLSearchParams(path.split('?')[1] || '').get('q') || '').toLowerCase();
      if (q.includes('samsung') || q.includes('display')) return [itemA];
      if (q.includes('protector')) return [itemB];
      return [itemA, itemB];
    }
    if (path.startsWith('/customers') && method === 'GET') {
      const q = (new URLSearchParams(path.split('?')[1] || '').get('q') || '').toLowerCase();
      if (!q) return sampleCustomers;
      return sampleCustomers.filter(
        (c) => (c.name || '').toLowerCase().includes(q) || (c.contact_no || '').includes(q),
      );
    }
    if (path === '/customers' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      opts.customerPosts?.push(body);
      return {
        customer_id: 'cust-new',
        name: body.name,
        contact_no: body.contact_no,
      };
    }
    if (path === '/sales' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      opts.salesOut?.push(body);
      return {
        sale_id: 'sale-1',
        invoice_no: 'INV-1001',
        grand_total: '1500.00',
        amount_paid: '1500.00',
        change_amount: '0.00',
        negative_stock: false,
        warranty_ids: [],
        replayed: false,
        version: 1,
        lines: [],
      };
    }
    if (path === '/branch/profile') return {};
    if (path.startsWith('/invoice-templates/default')) return {};
    return {};
  });
}

async function addItem(query: string, label: RegExp) {
  const input = screen.getByPlaceholderText(/Scan barcode/i);
  fireEvent.change(input, { target: { value: query } });
  const option = await screen.findByRole('option', { name: label }, { timeout: 2500 });
  fireEvent.click(option);
}

function renderSales() {
  return render(
    <ModalProvider>
      <SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />
    </ModalProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ltpos_default_doc_type', 'NO_PRINT');
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 13b-7 — POS Screen Redesign', () => {
  it('renders two-panel layout with empty cart message and disabled payment fields', async () => {
    const { container } = renderSales();

    expect(container.querySelector('.sales-top .sales-search-box')).toBeInTheDocument();
    expect(container.querySelector('.sales-workspace .sales-cart-panel')).toBeInTheDocument();
    expect(container.querySelector('.sales-workspace .sales-payment-panel')).toBeInTheDocument();
    expect(screen.getByText('Add items to start')).toBeInTheDocument();
    expect(screen.getByText('Walk-in Customer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change Customer' })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /COMPLETE SALE/i })).toBeDisabled();
    expect(screen.getByLabelText('Discount amount')).toBeDisabled();
    expect(screen.getByLabelText(/Cash received/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: '+ Split Payment' })).toBeDisabled();
  });

  it('renders cart table with #, Item, Qty, Price columns and inline edits', async () => {
    renderSales();
    await addItem('samsung', /Samsung M02 Display/i);
    await addItem('protector', /Screen Protector/i);

    const table = screen.getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(headers.slice(0, 4)).toEqual(['#', 'Item', 'Qty', 'Price']);

    const qtyInput = screen.getByLabelText('Quantity for Screen Protector') as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: '2' } });
    expect(screen.getAllByText('Rs. 1000.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Rs. 2000.00').length).toBeGreaterThanOrEqual(1);
  });

  it('hides Cash received and Change when Card or Online is selected, and sends exact payment', async () => {
    const salesOut: any[] = [];
    installApi({ salesOut });
    renderSales();
    await addItem('samsung', /Samsung M02 Display/i);

    // Cash selected by default → Cash received + Change visible
    expect(screen.getByLabelText(/Cash received/i)).toBeInTheDocument();
    expect(screen.getByText('Change')).toBeInTheDocument();

    // Switch to Card → Cash received + Change hidden, Complete Sale enabled
    fireEvent.click(screen.getByRole('radio', { name: 'Card' }));
    expect(screen.queryByLabelText(/Cash received/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Change')).not.toBeInTheDocument();
    const completeBtn = screen.getByRole('button', { name: /COMPLETE SALE/i });
    expect(completeBtn).not.toBeDisabled();

    // Switch to Online → still hidden
    fireEvent.click(screen.getByRole('radio', { name: 'Online' }));
    expect(screen.queryByLabelText(/Cash received/i)).not.toBeInTheDocument();

    fireEvent.click(completeBtn);
    await waitFor(() => expect(salesOut).toHaveLength(1));
    expect(salesOut[0].payments).toEqual([{ method: 'ONLINE', amount: '1000.00' }]);
    expect(salesOut[0].cash_received).toBeNull();
  });

  it('calculates Cash change and preserves split payment mode', async () => {
    const salesOut: any[] = [];
    installApi({ salesOut });
    renderSales();
    await addItem('samsung', /Samsung M02 Display/i);

    const cashInput = screen.getByLabelText(/Cash received/i);
    fireEvent.change(cashInput, { target: { value: '1200' } });
    expect(screen.getByText('Rs. 200.00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+ Split Payment' }));
    const splitCash = screen.getByLabelText(/Cash/i, { selector: 'input#pos-split-cash' });
    const splitCard = screen.getByLabelText(/Card/i, { selector: 'input#pos-split-card' });
    fireEvent.change(splitCash, { target: { value: '400' } });
    fireEvent.change(splitCard, { target: { value: '600' } });

    fireEvent.click(screen.getByRole('button', { name: /COMPLETE SALE/i }));
    await waitFor(() => expect(salesOut).toHaveLength(1));
    expect(salesOut[0].payments).toEqual([
      { method: 'CASH', amount: '400.00' },
      { method: 'CARD', amount: '600' },
    ]);
  });

  it('supports Rs, %, and BOTH discount preferences and distributes discount to sale lines', async () => {
    const salesOut: any[] = [];
    installApi({
      prefs: {
        default_discount_method: 'BOTH',
        invoice_auto_print: false,
        default_payment_method: 'CARD',
      },
      salesOut,
    });
    renderSales();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/preferences/pos'));
    await addItem('samsung', /Samsung M02 Display/i);
    await addItem('protector', /Screen Protector/i);

    // BOTH preference renders both Rs and % inputs
    const rsInput = screen.getByLabelText('Discount') as HTMLInputElement;
    const pctInput = screen.getByLabelText('Discount percentage') as HTMLInputElement;
    expect(rsInput).toBeInTheDocument();
    expect(pctInput).toBeInTheDocument();

    // 10% of 1500 = 150.00 -> distributed 100.00 + 50.00 across 1000 and 500 lines
    fireEvent.change(pctInput, { target: { value: '10' } });
    expect(rsInput.value).toBe('150.00');
    expect(screen.getByText('Rs. 1350.00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /COMPLETE SALE/i }));
    await waitFor(() => expect(salesOut).toHaveLength(1));
    expect(salesOut[0].lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ item_id: 'item-a', discount: '100.00' }),
        expect.objectContaining({ item_id: 'item-b', discount: '50.00' }),
      ]),
    );
  });

  it('opens Select Customer popup via portal, searches, selects, and resets to Walk-in', async () => {
    renderSales();
    fireEvent.click(screen.getByRole('button', { name: 'Change Customer' }));

    const dialog = await screen.findByRole('dialog', { name: 'Select Customer' });
    expect(dialog.parentElement).toBe(document.body);
    expect(within(dialog).getByText('Walk-in Customer')).toBeInTheDocument();

    fireEvent.change(within(dialog).getByPlaceholderText('Search name or phone...'), {
      target: { value: 'Sunil' },
    });
    const sunilRadio = await within(dialog).findByRole('radio', { name: /Sunil Perera/i });
    fireEvent.click(sunilRadio);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select' }));

    expect(screen.queryByRole('dialog', { name: 'Select Customer' })).not.toBeInTheDocument();
    expect(screen.getByText(/Sunil Perera · 077 123 4567/)).toBeInTheDocument();

    // Reset back to Walk-in via popup
    fireEvent.click(screen.getByRole('button', { name: 'Change Customer' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Select Customer' });
    fireEvent.click(within(dialog2).getByRole('radio', { name: /Walk-in Customer/i }));
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Select' }));
    expect(screen.getByText('Walk-in Customer')).toBeInTheDocument();
  });

  it('creates and selects a new customer from the New Customer popup with required validation', async () => {
    const customerPosts: any[] = [];
    installApi({ customerPosts });
    renderSales();

    fireEvent.click(screen.getByRole('button', { name: 'Change Customer' }));
    const selectDialog = await screen.findByRole('dialog', { name: 'Select Customer' });
    fireEvent.click(within(selectDialog).getByRole('button', { name: '+ New Customer' }));

    const newDialog = await screen.findByRole('dialog', { name: 'New Customer' });
    fireEvent.change(within(newDialog).getByLabelText('Name *'), { target: { value: 'Kamal Perera' } });
    fireEvent.change(within(newDialog).getByLabelText('Phone *'), { target: { value: '0715556666' } });
    fireEvent.change(within(newDialog).getByLabelText('Notes'), { target: { value: 'VIP buyer' } });

    fireEvent.click(within(newDialog).getByRole('button', { name: 'Save & Select' }));

    await waitFor(() => expect(customerPosts).toHaveLength(1));
    expect(customerPosts[0]).toEqual({
      name: 'Kamal Perera',
      contact_no: '0715556666',
      notes: 'VIP buyer',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Kamal Perera · 071 555 6666/)).toBeInTheDocument();
  });
});
