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
import { Purchases } from '../purchases/Purchases';

const apiMock = vi.mocked(api);

const saleItem = {
  item_id: 'item-sale-1',
  item_code: 'CAB-1',
  description: 'Test cable',
  sale_price: '100.00',
  stock: '5',
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
  warranty_default: null,
};
const saleItem2 = {
  item_id: 'item-sale-2',
  item_code: 'CAB-2',
  description: 'Second cable',
  sale_price: '250.00',
  stock: '4',
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
  warranty_default: null,
};
const purchaseImeiItem = {
  item_id: 'item-imei-1',
  item_code: 'IMEI-1',
  description: 'IMEI phone',
  sale_price: '500.00',
  stock: 0,
  is_serialized: true,
  tracking_method: 'IMEI',
  category_id: 'cat-1',
};
const purchaseFifoItem = {
  item_id: 'item-fifo-1',
  item_code: 'FIFO-1',
  description: 'Counted cable',
  sale_price: '50.00',
  stock: 10,
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
  category_id: 'cat-1',
};

type Hold = {
  id: string;
  hold_type: 'SALE' | 'PURCHASE';
  label: string | null;
  item_count: number;
  total_amount: string | number | null;
  created_at: string;
  updated_at: string;
  cashier_id: string;
  cashier_name: string;
  branch_id: string;
  version: number;
  payload: any;
};

type ApiState = {
  permissions: string[];
  holds: Hold[];
  posts: any[];
  resumes: string[];
  deletes: string[];
  purchases: any[];
  failHoldPost?: boolean;
  listOverride?: Hold[];
  searchResults: any[];
};

function makeState(overrides: Partial<ApiState> = {}): ApiState {
  return {
    permissions: ['SALE_CREATE', 'PURCHASE_ENTRY'],
    holds: [],
    posts: [],
    resumes: [],
    deletes: [],
    purchases: [],
    searchResults: [saleItem, saleItem2, purchaseImeiItem, purchaseFifoItem],
    ...overrides,
  };
}

let state: ApiState = makeState();

function holdSummary(hold: Hold) {
  const { payload, branch_id, version, ...summary } = hold;
  return summary;
}

function installApi() {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/permissions/mine') {
      return state.permissions.map((code) => ({ code, name: code }));
    }
    if (path.startsWith('/inventory/serialized/search')) return [];
    if (path.startsWith('/inventory/items/search')) {
      return state.searchResults;
    }
    if (path === '/items/masters') {
      return { categories: [], item_types: [] };
    }
    if (path.startsWith('/items/') && method === 'GET') {
      const id = path.split('/')[2].split('?')[0];
      return state.searchResults.find((item) => item.item_id === id) || {};
    }
    if (path === '/branch/profile') return {};
    if (path.startsWith('/invoice-templates/default')) return {};
    if (path.startsWith('/admin/suppliers')) return [];
    if (path.startsWith('/held-bills?')) {
      const params = new URLSearchParams(path.split('?')[1] || '');
      const type = params.get('hold_type');
      const q = (params.get('q') || '').toLowerCase();
      const source = state.listOverride ?? state.holds.filter((h) => !type || h.hold_type === type);
      const filtered = source.filter((h) => !type || h.hold_type === type)
        .filter((h) => !q || String(h.label || '').toLowerCase().includes(q));
      return filtered.map(holdSummary);
    }
    if (path === '/held-bills' && method === 'POST') {
      if (state.failHoldPost) throw new Error('Hold failed');
      const body = JSON.parse(String(init?.body));
      state.posts.push(body);
      const hold: Hold = {
        id: `hold-${state.holds.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
        hold_type: body.hold_type,
        label: body.label ?? null,
        item_count: body.item_count,
        total_amount: body.total_amount ?? null,
        created_at: '2026-12-17T10:00:00Z',
        updated_at: '2026-12-17T10:00:00Z',
        cashier_id: 'cashier-1',
        cashier_name: 'Cashier One',
        branch_id: 'branch-1',
        version: 1,
        payload: body.payload,
      };
      state.holds.push(hold);
      return hold;
    }
    const resumeMatch = /^\/held-bills\/([^/]+)\/resume$/.exec(path);
    if (resumeMatch && method === 'POST') {
      const index = state.holds.findIndex((h) => h.id === resumeMatch[1]);
      if (index < 0) throw new Error('Held bill not found');
      const [hold] = state.holds.splice(index, 1);
      state.resumes.push(hold.id);
      return hold;
    }
    const idMatch = /^\/held-bills\/([^/?]+)$/.exec(path);
    if (idMatch && method === 'DELETE') {
      const index = state.holds.findIndex((h) => h.id === idMatch[1]);
      if (index >= 0) state.holds.splice(index, 1);
      state.deletes.push(idMatch[1]);
      return { deleted: true, id: idMatch[1] };
    }
    if (path === '/purchases' && method === 'POST') {
      state.purchases.push(JSON.parse(String(init?.body)));
      return { purchase_id: 'p1', status: 'COMPLETED' };
    }
    return {};
  });
}

async function addPosItem(query: string, expectedName: RegExp) {
  const input = screen.getByPlaceholderText(/Scan barcode/i);
  fireEvent.change(input, { target: { value: query } });
  const option = await screen.findByRole('option', { name: expectedName }, { timeout: 2500 });
  fireEvent.click(option);
}

async function addPurchaseLine(itemCode: string) {
  fireEvent.click(await screen.findByRole('button', { name: /Add Line/i }));
  fireEvent.change(screen.getByLabelText('Search item for this line'), { target: { value: 'item' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(itemCode) }));
}

async function submitHoldPrompt(label: string) {
  const input = await screen.findByPlaceholderText(/e\.g\./i);
  fireEvent.change(input, { target: { value: label } });
  fireEvent.click(screen.getByRole('button', { name: 'Hold' }));
}

function renderSales(isAdmin = false, onError = vi.fn()) {
  render(
    <ModalProvider>
      <SalesTab isAdmin={isAdmin} onError={onError} onNavigate={vi.fn()} />
    </ModalProvider>,
  );
  return onError;
}

function renderPurchases(isAdmin = false, onError = vi.fn()) {
  render(
    <ModalProvider>
      <Purchases isAdmin={isAdmin} onError={onError} />
    </ModalProvider>,
  );
  return onError;
}

function saleHold(overrides: Partial<Hold> = {}): Hold {
  return {
    id: 'hold-sale-1',
    hold_type: 'SALE',
    label: 'Customer A',
    item_count: 1,
    total_amount: '100.00',
    created_at: '2026-12-17T10:00:00Z',
    updated_at: '2026-12-17T10:00:00Z',
    cashier_id: 'cashier-1',
    cashier_name: 'Cashier One',
    branch_id: 'branch-1',
    version: 1,
    payload: {
      customer_id: null,
      customer_name: null,
      customer_contact: null,
      manual_invoice_ref: 'MAN-123',
      document_type: 'MANUAL',
      notes: null,
      lines: [
        {
          item_id: saleItem2.item_id,
          quantity: '2',
          unit_price: '250.00',
          discount: '20.00',
          serialized_unit_id: null,
          warranty_override: null,
          admin_override: null,
          override_reason: null,
        },
      ],
      discount_total: 20,
      payment_placeholder: { method: 'CASH', cash_received: 480 },
    },
    ...overrides,
  };
}

function purchaseHold(overrides: Partial<Hold> = {}): Hold {
  return {
    id: 'hold-purchase-1',
    hold_type: 'PURCHASE',
    label: 'Supplier delivery',
    item_count: 1,
    total_amount: null,
    created_at: '2026-12-17T11:00:00Z',
    updated_at: '2026-12-17T11:00:00Z',
    cashier_id: 'cashier-1',
    cashier_name: 'Cashier One',
    branch_id: 'branch-1',
    version: 1,
    payload: {
      reference_no: 'SUP-REF-9',
      supplier_id: null,
      purchase_date: '2026-12-10',
      notes: 'Held purchase note',
      lines: [
        {
          item_id: purchaseImeiItem.item_id,
          quantity: '2',
          unit_cost: null,
          line_date: '2026-12-10',
          notes: null,
          serial_numbers: ['111111111111111', '222222222222222'],
        },
      ],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ltpos_default_doc_type', 'NO_PRINT');
  state = makeState();
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 9 Part C — POS hold bill', () => {
  it('shows Hold Sale with cart items and sends the contract payload', async () => {
    renderSales();
    await addPosItem('cable', /Test cable/i);
    const holdButton = await screen.findByRole('button', { name: 'Hold Sale' });
    fireEvent.click(holdButton);
    await submitHoldPrompt('Customer X');

    await waitFor(() => expect(state.posts).toHaveLength(1));
    const body = state.posts[0];
    expect(body.hold_type).toBe('SALE');
    expect(body.label).toBe('Customer X');
    expect(body.item_count).toBe(1);
    expect(body.total_amount).toBe('100.00');
    expect(body.payload.document_type).toBe('NO_PRINT');
    expect(body.payload.lines).toHaveLength(1);
    expect(body.payload.lines[0]).toMatchObject({
      item_id: saleItem.item_id,
      quantity: '1',
      unit_price: '100.00',
      discount: '0',
      serialized_unit_id: null,
      admin_override: null,
      override_reason: null,
    });
    expect(body.payload.payment_placeholder).toEqual({ method: null, cash_received: null });
  });

  it('clears the cart on hold success and shows the hold toast', async () => {
    renderSales();
    await addPosItem('cable', /Test cable/i);
    fireEvent.click(await screen.findByRole('button', { name: 'Hold Sale' }));
    await submitHoldPrompt('Customer X');

    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(await screen.findByText(/Held — Customer X/)).toBeInTheDocument();
    expect(screen.getByText('Cart is empty')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hold Sale' })).not.toBeInTheDocument();
  });

  it('preserves the cart when the hold request fails', async () => {
    state.failHoldPost = true;
    const onError = renderSales();
    await addPosItem('cable', /Test cable/i);
    fireEvent.click(await screen.findByRole('button', { name: 'Hold Sale' }));
    await submitHoldPrompt('Will fail');

    await waitFor(() => expect(onError).toHaveBeenCalledWith('Hold failed'));
    expect(screen.getByText('Test cable')).toBeInTheDocument();
    expect(screen.queryByText('Cart is empty')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hold Sale' })).toBeInTheDocument();
  });

  it('shows the held count and hides Hold Sale without SALE_CREATE', async () => {
    state.permissions = [];
    state.holds = [saleHold(), saleHold({ id: 'hold-sale-2', label: 'Customer B' })];
    renderSales();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/permissions/mine'));
    await addPosItem('cable', /Test cable/i);
    expect(screen.queryByRole('button', { name: 'Hold Sale' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Held \(/ })).not.toBeInTheDocument();
  });

  it('shows the correct held count on the Held button', async () => {
    state.holds = [saleHold(), saleHold({ id: 'hold-sale-2', label: 'Customer B' })];
    renderSales();
    expect(await screen.findByRole('button', { name: 'Held (2)' })).toBeInTheDocument();
  });

  it('opens the held bills panel and lists holds', async () => {
    state.holds = [saleHold(), saleHold({ id: 'hold-sale-2', label: 'Customer B', item_count: 3, total_amount: '750.00' })];
    renderSales();
    fireEvent.click(await screen.findByRole('button', { name: 'Held (2)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    expect(within(dialog).getByText('Customer A')).toBeInTheDocument();
    expect(within(dialog).getByText('Customer B')).toBeInTheDocument();
    expect(within(dialog).getByText('Rs. 750.00')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: 'Resume' })).toHaveLength(2);
    expect(within(dialog).getAllByRole('button', { name: 'Delete' })).toHaveLength(2);
  });

  it('shows empty state when there are no held bills', async () => {
    renderSales();
    fireEvent.click(await screen.findByRole('button', { name: 'Held (0)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    expect(await within(dialog).findByText('No held bills')).toBeInTheDocument();
  });

  it('resumes a hold with confirmation and replaces the current cart', async () => {
    state.holds = [saleHold()];
    renderSales();
    await addPosItem('Test cable', /Test cable/i);
    fireEvent.click(await screen.findByRole('button', { name: /Held \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Resume' }));

    const confirmDialog = await screen.findByRole('dialog', { name: 'Resume held bill' });
    expect(within(confirmDialog).getByText(/Current cart will be replaced\. Continue\?/)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(state.resumes).toEqual(['hold-sale-1']));
    expect(await screen.findByText('Second cable')).toBeInTheDocument();
    expect(screen.queryByText('Test cable')).not.toBeInTheDocument();
    expect(screen.getByText('Resumed — Customer A')).toBeInTheDocument();
    // Manual invoice reference, quantity and discount restored from payload.
    expect((screen.getByPlaceholderText('Handwritten invoice reference') as HTMLInputElement).value).toBe('MAN-123');
    expect((screen.getByDisplayValue('2') as HTMLInputElement)).toBeInTheDocument();
    expect((screen.getByDisplayValue('20.00') as HTMLInputElement)).toBeInTheDocument();
    expect(state.holds).toHaveLength(0);
  });

  it('does not list another cashier\'s hold for a cashier user', async () => {
    const own = saleHold({ id: 'own', label: 'Own hold', cashier_id: 'cashier-1' });
    const other = saleHold({ id: 'other', label: 'Other hold', cashier_id: 'cashier-2', cashier_name: 'Cashier Two' });
    state.holds = [own, other];
    state.listOverride = [own];
    renderSales();
    fireEvent.click(await screen.findByRole('button', { name: /Held \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    expect(within(dialog).getByText('Own hold')).toBeInTheDocument();
    expect(within(dialog).queryByText('Other hold')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Cashier')).not.toBeInTheDocument();
  });

  it('admin sees all branch holds and the cashier column', async () => {
    const own = saleHold({ id: 'own', label: 'Own hold', cashier_id: 'cashier-1', cashier_name: 'Cashier One' });
    const other = saleHold({ id: 'other', label: 'Other hold', cashier_id: 'cashier-2', cashier_name: 'Cashier Two' });
    state.holds = [own, other];
    renderSales(true);
    fireEvent.click(await screen.findByRole('button', { name: /Held \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    expect(within(dialog).getByText('Own hold')).toBeInTheDocument();
    expect(within(dialog).getByText('Other hold')).toBeInTheDocument();
    expect(within(dialog).getByText('Cashier')).toBeInTheDocument();
    expect(within(dialog).getByText('Cashier Two')).toBeInTheDocument();
  });

  it('deletes a hold after confirmation and refreshes the list', async () => {
    state.holds = [saleHold()];
    renderSales();
    fireEvent.click(await screen.findByRole('button', { name: /Held \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Bills' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Delete held bill?' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(state.deletes).toEqual(['hold-sale-1']));
    expect(await within(dialog).findByText('No held bills')).toBeInTheDocument();
    expect(state.holds).toHaveLength(0);
  });
});

describe('Chunk 9 Part D — Purchase hold bill', () => {
  it('Hold Purchase sends the contract payload including IMEI serial numbers', async () => {
    renderPurchases();
    await addPurchaseLine('IMEI-1');
    fireEvent.change(screen.getByLabelText('IMEI list for this line'), {
      target: { value: '111111111111111\n222222222222222' },
    });
    fireEvent.change(screen.getByPlaceholderText('Supplier invoice / GRN'), { target: { value: 'SUP-REF-9' } });
    fireEvent.change(screen.getByPlaceholderText('Optional purchase note'), { target: { value: 'Held note' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Hold Purchase' }));
    await submitHoldPrompt('Supplier X');

    await waitFor(() => expect(state.posts).toHaveLength(1));
    const body = state.posts[0];
    expect(body.hold_type).toBe('PURCHASE');
    expect(body.label).toBe('Supplier X');
    expect(body.item_count).toBe(1);
    expect(body.payload.reference_no).toBe('SUP-REF-9');
    expect(body.payload.notes).toBe('Held note');
    expect(body.payload.lines).toHaveLength(1);
    expect(body.payload.lines[0]).toMatchObject({
      item_id: purchaseImeiItem.item_id,
      quantity: '2',
      unit_cost: null,
      serial_numbers: ['111111111111111', '222222222222222'],
    });
  });

  it('resets the purchase form on hold success', async () => {
    renderPurchases();
    await addPurchaseLine('FIFO-1');
    fireEvent.change(screen.getByPlaceholderText('Supplier invoice / GRN'), { target: { value: 'REF-1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Hold Purchase' }));
    await submitHoldPrompt('Supplier X');

    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(screen.getByText('No lines yet')).toBeInTheDocument();
    expect((screen.getByPlaceholderText('Supplier invoice / GRN') as HTMLInputElement).value).toBe('');
  });

  it('preserves the purchase form when hold fails', async () => {
    state.failHoldPost = true;
    const onError = renderPurchases();
    await addPurchaseLine('FIFO-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Hold Purchase' }));
    await submitHoldPrompt('Will fail');
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Hold failed'));
    expect(screen.getByText(/FIFO-1/)).toBeInTheDocument();
  });

  it('Held Purchases panel lists purchase holds only, not sale holds', async () => {
    state.holds = [saleHold(), purchaseHold()];
    renderPurchases();
    fireEvent.click(await screen.findByRole('button', { name: 'Held Purchases (1)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Purchases' });
    expect(within(dialog).getByText('Supplier delivery')).toBeInTheDocument();
    expect(within(dialog).queryByText('Customer A')).not.toBeInTheDocument();
    const listCall = apiMock.mock.calls.find(([path]) => String(path).startsWith('/held-bills?'));
    expect(String(listCall?.[0])).toContain('hold_type=PURCHASE');
  });

  it('resumes a purchase hold and restores header fields and IMEI serial numbers', async () => {
    state.holds = [purchaseHold()];
    renderPurchases();
    fireEvent.click(await screen.findByRole('button', { name: /Held Purchases \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Purchases' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(state.resumes).toEqual(['hold-purchase-1']));
    await waitFor(() => {
      expect((screen.getByPlaceholderText('Supplier invoice / GRN') as HTMLInputElement).value).toBe('SUP-REF-9');
    });
    expect((screen.getByPlaceholderText('Optional purchase note') as HTMLTextAreaElement).value).toBe('Held purchase note');
    expect((screen.getByDisplayValue('2026-12-10') as HTMLInputElement)).toBeInTheDocument();
    expect(await screen.findByText(/IMEI phone/i)).toBeInTheDocument();
    expect((screen.getByLabelText('IMEI list for this line') as HTMLTextAreaElement).value)
      .toBe('111111111111111\n222222222222222');
  });

  it('deletes a purchase hold after confirmation', async () => {
    state.holds = [purchaseHold()];
    renderPurchases();
    fireEvent.click(await screen.findByRole('button', { name: /Held Purchases \(/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Held Purchases' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Delete held bill?' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.deletes).toEqual(['hold-purchase-1']));
    expect(state.holds).toHaveLength(0);
  });

  it('hides Hold Purchase when the user lacks PURCHASE_ENTRY', async () => {
    state.permissions = ['SALE_CREATE'];
    renderPurchases();
    await addPurchaseLine('FIFO-1');
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/permissions/mine'));
    expect(screen.queryByRole('button', { name: 'Hold Purchase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Held Purchases \(/ })).not.toBeInTheDocument();
  });
});
