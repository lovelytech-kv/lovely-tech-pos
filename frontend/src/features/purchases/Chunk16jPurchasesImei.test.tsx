import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { Purchases } from './Purchases';

const apiMock = vi.mocked(api);

const items = {
  imei: {
    item_id: 'item-imei',
    item_code: 'PHN-001',
    description: 'Samsung A06',
    stock: 0,
    is_serialized: true,
    tracking_method: 'IMEI',
    category_id: 'cat-phn',
  },
  iu: {
    item_id: 'item-iu',
    item_code: 'DSP-001',
    description: 'A06 Display',
    stock: 0,
    is_serialized: true,
    tracking_method: 'INDIVIDUAL_UNIT',
    category_id: 'cat-dsp',
  },
  fifo: {
    item_id: 'item-fifo',
    item_code: 'CBL-001',
    description: 'USB-C Cable',
    stock: 0,
    is_serialized: false,
    tracking_method: 'QUANTITY_FIFO',
    category_id: 'cat-phn',
  },
};

function installApi(captures?: { posts?: any[] }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/items/masters') {
      return {
        categories: [
          { id: 'cat-phn', name: 'Phones', code_prefix: 'PHN', unit_prefix: null },
          { id: 'cat-dsp', name: 'Displays', code_prefix: 'DSP', unit_prefix: 'DSP' },
        ],
        item_types: [],
      };
    }
    if (path.startsWith('/inventory/items/search')) return Object.values(items);
    if (path.startsWith('/admin/suppliers')) return [];
    if (path.startsWith('/held-bills')) return [];
    if (path === '/purchases' && method === 'POST') {
      captures?.posts?.push(JSON.parse(String(init?.body)));
      return { purchase_id: 'p1', status: 'COMPLETED' };
    }
    if (path.startsWith('/purchases?q=') || path === '/purchases') {
      return [
        {
          purchase_id: 'p-hist-1',
          purchase_date: '2026-12-24',
          reference_no: 'INV-IMEI-5',
          supplier_id: null,
          supplier_name: null,
          status: 'COMPLETED',
          line_count: 2,
          total_quantity: 2,
          total_cost: 60000,
          pending_cost_lines: 0,
          created_by: 'Admin',
          item_search: 'PHN-001 Samsung A06',
          serial_numbers: ['359900000000001', '359900000000002'],
        },
      ];
    }
    if (path === '/purchases/p-hist-1') {
      return {
        purchase_id: 'p-hist-1',
        purchase_date: '2026-12-24',
        reference_no: 'INV-IMEI-5',
        supplier_id: null,
        supplier_name: null,
        notes: null,
        status: 'COMPLETED',
        version: 1,
        line_count: 2,
        total_quantity: 2,
        total_cost: 60000,
        pending_cost_lines: 0,
        created_by: 'Admin',
        lines: [
          {
            purchase_line_id: 'l1',
            item_id: 'item-imei',
            item_code: 'PHN-001',
            item_description: 'Samsung A06',
            quantity: 1,
            unit_cost: 30000,
            line_date: '2026-12-24',
            line_total: 30000,
            version: 1,
            tracking_method: 'IMEI',
            serial_numbers: ['359900000000001'],
          },
          {
            purchase_line_id: 'l2',
            item_id: 'item-imei',
            item_code: 'PHN-001',
            item_description: 'Samsung A06',
            quantity: 1,
            unit_cost: 30000,
            line_date: '2026-12-24',
            line_total: 30000,
            version: 1,
            tracking_method: 'IMEI',
            serial_numbers: ['359900000000002'],
          },
        ],
      };
    }
    return {};
  });
}

async function addLineAndPick(itemCode: string) {
  fireEvent.click(await screen.findByRole('button', { name: /Add Line/i }));
  const inputs = screen.getAllByLabelText('Search item for this line');
  const searchInput = inputs[inputs.length - 1];
  fireEvent.change(searchInput, { target: { value: 'a' } });
  const searchButtons = screen.getAllByRole('button', { name: 'Search' });
  fireEvent.click(searchButtons[searchButtons.length - 1]);
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByRole('button', { name: new RegExp(itemCode) }));
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
}

beforeEach(() => {
  vi.clearAllMocks();
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 16j — IMEI multi-line purchase & serial history display', () => {
  it('allows multiple separate lines for the same IMEI item without merging', async () => {
    const captures = { posts: [] as any[] };
    installApi(captures);
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);

    await addLineAndPick('PHN-001');
    await addLineAndPick('PHN-001');
    await addLineAndPick('PHN-001');

    const serialBoxes = screen.getAllByLabelText('IMEI list for this line');
    expect(serialBoxes).toHaveLength(3);
    fireEvent.change(serialBoxes[0], { target: { value: '359900000000001' } });
    fireEvent.change(serialBoxes[1], { target: { value: '359900000000002' } });
    fireEvent.change(serialBoxes[2], { target: { value: '359900000000003' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Purchase' }));
    await waitFor(() => expect(captures.posts).toHaveLength(1));
    expect(captures.posts[0].lines).toHaveLength(3);
    expect(captures.posts[0].lines.map((l: any) => l.serial_numbers)).toEqual([
      ['359900000000001'],
      ['359900000000002'],
      ['359900000000003'],
    ]);
  });

  it('allows multiple separate lines for INDIVIDUAL_UNIT items without merging', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineAndPick('DSP-001');
    await addLineAndPick('DSP-001');
    expect(screen.getAllByLabelText('Line quantity')).toHaveLength(2);
  });

  it('keeps merge-by-item behavior for QUANTITY_FIFO items', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineAndPick('CBL-001');
    await addLineAndPick('CBL-001');
    const qtyInputs = screen.getAllByLabelText('Line quantity') as HTMLInputElement[];
    expect(qtyInputs).toHaveLength(1);
    expect(qtyInputs[0].value).toBe('2');
  });

  it('shows Items column and IMEI/serial badges in Purchase History list and invoice ref in detail modal', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    expect(await screen.findByText('359900000000001')).toBeInTheDocument();
    expect(screen.getByText('359900000000002')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Items' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Invoice ref' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('PHN-001 Samsung A06'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('INV-IMEI-5');
    expect(dialog).toHaveTextContent('IMEI / Serial:');
    expect(dialog).toHaveTextContent('359900000000001');
    expect(dialog).toHaveTextContent('359900000000002');
  });
});
