import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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

const itemIndividual = {
  item_id: 'item-iu',
  item_code: 'DSP-1',
  description: 'DSP unit item',
  sale_price: '500.00',
  stock: '5',
  is_serialized: true,
  tracking_method: 'INDIVIDUAL_UNIT',
};
const itemImei = {
  item_id: 'item-imei',
  item_code: 'IMEI-1',
  description: 'IMEI phone',
  sale_price: '700.00',
  stock: '2',
  is_serialized: true,
  tracking_method: 'IMEI',
};
const itemQty = {
  item_id: 'item-qty',
  item_code: 'QTY-1',
  description: 'Counted cable',
  sale_price: '100.00',
  stock: '10',
  is_serialized: false,
  tracking_method: 'QUANTITY_FIFO',
};

const units = [
  {
    unit_id: 'u-fifo',
    serial_number: 'DSP00001',
    purchase_lot_id: 'lot-old',
    lot_date: '2026-01-05',
    is_fifo_next: true,
    unit_cost: '100.00',
    purchase_line_id: 'pl-1',
  },
  {
    unit_id: 'u-new',
    serial_number: 'DSP00003',
    purchase_lot_id: 'lot-new',
    lot_date: '2026-02-05',
    is_fifo_next: false,
    unit_cost: '300.00',
    purchase_line_id: 'pl-2',
  },
];

function installApi(captures?: { sales?: any[]; unitsRequests?: string[] }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/inventory/serialized/search')) {
      const query = new URLSearchParams(path.split('?')[1] || '').get('q') || '';
      if (query === 'IMEI-123') {
        return [{
          serialized_unit_id: 'u-imei',
          serial_number: 'IMEI-123',
          status: 'IN_STOCK',
          item_id: 'item-imei',
          item_code: 'IMEI-1',
          description: 'IMEI phone',
        }];
      }
      return [];
    }
    if (path.startsWith('/inventory/items/') && path.includes('/available-units')) {
      captures?.unitsRequests?.push(path);
      return units;
    }
    if (path.startsWith('/inventory/items/search')) {
      const params = new URLSearchParams(path.split('?')[1] || '');
      const q = (params.get('q') || '').toLowerCase();
      if (q.includes('imei')) return [itemImei];
      if (q.includes('qty')) return [itemQty];
      if (q.includes('dsp') || q.includes('unit')) return [itemIndividual];
      return [];
    }
    if (path === '/sales' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      captures?.sales?.push(body);
      return {
        sale_id: 'sale-1',
        invoice_no: 'INV-0001',
        grand_total: '500.00',
        amount_paid: '500.00',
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

async function addItemByQuery(query: string, expectedName: RegExp) {
  const input = screen.getByPlaceholderText(/Scan barcode/i);
  fireEvent.change(input, { target: { value: query } });
  const option = await screen.findByRole('option', { name: expectedName }, { timeout: 2500 });
  fireEvent.click(option);
}

async function openPicker() {
  fireEvent.click(screen.getByRole('button', { name: 'Select Unit' }));
  await screen.findByText('DSP00001');
}

function rowForUnit(code: string): HTMLElement {
  return screen.getByText(code).closest('.unit-picker-row') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ltpos_default_doc_type', 'NO_PRINT');
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 6c Part C — POS unit picker, scan and FIFO warning', () => {
  it('loads units, highlights fifo_next and selects the FIFO-next unit', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();

    const firstRow = rowForUnit('DSP00001');
    const secondRow = rowForUnit('DSP00003');
    expect(within(firstRow).getByText('FIFO')).toBeInTheDocument();
    expect(within(firstRow).getByText('(FIFO Next)')).toBeInTheDocument();
    expect(within(secondRow).queryByText('(FIFO Next)')).not.toBeInTheDocument();
    expect(within(firstRow).getByText(/Lot date: 2026-01-05/)).toBeInTheDocument();

    fireEvent.click(within(firstRow).getByRole('button', { name: 'Select' }));
    expect(screen.getByText('DSP00001')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select Unit' })).not.toBeInTheDocument();
  });

  it('hides unit_cost from cashiers and shows it to admins', async () => {
    const { unmount } = render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();
    expect(screen.queryByText(/Cost Rs\./)).not.toBeInTheDocument();
    unmount();

    render(<SalesTab isAdmin onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();
    expect(screen.getByText('Cost Rs. 100.00')).toBeInTheDocument();
    expect(screen.getByText('Cost Rs. 300.00')).toBeInTheDocument();
  });

  it('shows a FIFO warning with no override for cashiers', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();
    fireEvent.click(within(rowForUnit('DSP00003')).getByRole('button', { name: 'Select' }));

    expect(screen.getByText('This unit is not the FIFO-next unit.')).toBeInTheDocument();
    expect(screen.queryByText('Continue with override')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select FIFO-next unit instead' })).toBeInTheDocument();
  });

  it('shows admin override controls and sends admin_override + override_reason on save', async () => {
    const captures = { sales: [] as any[] };
    installApi(captures);
    render(<SalesTab isAdmin onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();
    fireEvent.click(within(rowForUnit('DSP00003')).getByRole('button', { name: 'Select' }));

    expect(screen.getByText('This unit is not the FIFO-next unit.')).toBeInTheDocument();
    const overrideToggle = screen.getByLabelText('Continue with override') as HTMLInputElement;
    fireEvent.click(overrideToggle);
    fireEvent.change(screen.getByLabelText('Override reason'), { target: { value: 'Newer batch requested' } });

    const cashInput = document.querySelectorAll<HTMLInputElement>('.payment-method input')[0];
    fireEvent.change(cashInput, { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /Complete Sale/i }));

    await waitFor(() => expect(captures.sales).toHaveLength(1));
    const line = captures.sales[0].lines[0];
    expect(line.serialized_unit_id).toBe('u-new');
    expect(line.admin_override).toBe(true);
    expect(line.override_reason).toBe('Newer batch requested');
  });

  it('auto-selects a unit when an exact code is scanned into the picker search', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('dsp', /DSP unit item/i);
    await openPicker();

    const scanInput = screen.getByLabelText('Search or scan unit code');
    fireEvent.change(scanInput, { target: { value: 'DSP00003' } });
    fireEvent.keyDown(scanInput, { key: 'Enter' });

    expect(screen.getByText('DSP00003')).toBeInTheDocument();
    expect(screen.getByText('This unit is not the FIFO-next unit.')).toBeInTheDocument();
  });

  it('leaves QUANTITY_FIFO lines unchanged', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('qty', /Counted cable/i);

    expect(screen.queryByRole('button', { name: 'Select Unit' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Unit required/)).not.toBeInTheDocument();
    expect(screen.getByText(/Added: Counted cable/)).toBeInTheDocument();
  });

  it('keeps the existing Chunk 5 IMEI scan flow working', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    await addItemByQuery('imei', /IMEI phone/i);
    expect(screen.getByText(/IMEI required/)).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Scan barcode/i);
    fireEvent.change(input, { target: { value: 'IMEI-123' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByText('IMEI: IMEI-123')).toBeInTheDocument());
    expect(screen.getByText(/Added: IMEI phone \(IMEI: IMEI-123\)/)).toBeInTheDocument();
  });
});
