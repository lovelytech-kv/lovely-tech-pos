import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { Purchases } from './Purchases';

const apiMock = vi.mocked(api);

const items = {
  individual: {
    item_id: 'item-iu',
    item_code: 'DSP-1',
    description: 'DSP unit item',
    stock: 0,
    is_serialized: true,
    tracking_method: 'INDIVIDUAL_UNIT',
    category_id: 'cat-iu',
  },
  imei: {
    item_id: 'item-imei',
    item_code: 'IMEI-1',
    description: 'IMEI phone',
    stock: 0,
    is_serialized: true,
    tracking_method: 'IMEI',
    category_id: 'cat-imei',
  },
  fifo: {
    item_id: 'item-fifo',
    item_code: 'FIFO-1',
    description: 'Counted cable',
    stock: 0,
    is_serialized: false,
    tracking_method: 'QUANTITY_FIFO',
    category_id: 'cat-imei',
  },
};

function installApi(captures?: { posts?: any[] }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/items/masters') {
      return {
        categories: [
          { id: 'cat-iu', name: 'DSP', parent_id: null, code_prefix: 'IMD', unit_prefix: 'DSP' },
          { id: 'cat-imei', name: 'Phones', parent_id: null, code_prefix: 'PHN', unit_prefix: null },
        ],
        item_types: [],
      };
    }
    if (path.startsWith('/items/') && method === 'GET') {
      const id = path.split('/')[2];
      return Object.values(items).find((item) => item.item_id === id) || {};
    }
    if (path.startsWith('/inventory/items/search')) {
      return Object.values(items);
    }
    if (path === '/purchases' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      captures?.posts?.push(body);
      return { purchase_id: 'p1', status: 'COMPLETED' };
    }
    if (path.startsWith('/admin/suppliers')) return [];
    return {};
  });
}

async function addLineFor(itemCode: string) {
  fireEvent.click(await screen.findByRole('button', { name: /Add Line/i }));
  fireEvent.change(screen.getByLabelText('Search item for this line'), { target: { value: 'item' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(itemCode) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 6c Part B — purchase unit code preview', () => {
  it('hides the serial input and previews auto-generated unit codes for INDIVIDUAL_UNIT', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineFor('DSP-1');

    expect(screen.queryByLabelText('IMEI list for this line')).not.toBeInTheDocument();
    expect(screen.getByText(/1 unit code will be auto-generated \(e\.g\., DSP00001\)/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Line quantity'), { target: { value: '3' } });
    expect(screen.getByText('3 unit codes will be auto-generated (e.g., DSP00001 ... DSP00003)')).toBeInTheDocument();
  });

  it('keeps the serial input and hint for IMEI items', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineFor('IMEI-1');

    expect(screen.getByLabelText('IMEI list for this line')).toBeInTheDocument();
    expect(screen.getByText('Enter one IMEI per unit (quantity must match)')).toBeInTheDocument();
  });

  it('leaves QUANTITY_FIFO lines unchanged', async () => {
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineFor('FIFO-1');

    expect(screen.getByLabelText('Line quantity')).toBeInTheDocument();
    expect(screen.queryByLabelText('IMEI list for this line')).not.toBeInTheDocument();
    expect(screen.queryByText(/unit code.*auto-generated/i)).not.toBeInTheDocument();
  });

  it('saves numeric quantity without serial_numbers and shows a success notice for INDIVIDUAL_UNIT', async () => {
    const captures = { posts: [] as any[] };
    installApi(captures);
    render(<ModalProvider><Purchases isAdmin onError={vi.fn()} /></ModalProvider>);
    await addLineFor('DSP-1');
    fireEvent.change(screen.getByLabelText('Line quantity'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Purchase' }));

    await waitFor(() => expect(captures.posts).toHaveLength(1));
    expect(captures.posts[0].lines[0].quantity).toBe('2');
    expect(captures.posts[0].lines[0].serial_numbers).toBeUndefined();
    expect(await screen.findByRole('status')).toHaveTextContent('2 unit codes generated. View in Stock → Serialized.');
  });

  it('does not show buy cost fields to a cashier', async () => {
    render(<ModalProvider><Purchases isAdmin={false} onError={vi.fn()} /></ModalProvider>);
    await addLineFor('DSP-1');
    expect(screen.queryByText('Unit cost')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Unit cost')).not.toBeInTheDocument();
    expect(screen.queryByText('Line total')).not.toBeInTheDocument();
  });
});
