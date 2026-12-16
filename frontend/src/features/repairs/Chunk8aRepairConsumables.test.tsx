import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { RepairWorkspace } from './RepairWorkspace';

const apiMock = vi.mocked(api);

const baseDetail = {
  repair_id: 'r1',
  repair_no: 'REP-000001',
  status: 'CHECKING',
  version: 1,
  device_brand: 'Samsung',
  model: 'A15',
  device_imei: null,
  customer_name: 'Asha',
  contact_no: '0771234567',
  date_in: '2026-12-16T10:00:00+05:30',
  parts: [],
  consumables: [],
  payments: [],
};

const searchRows = [
  {
    item_id: 'cons-1',
    item_code: 'GLC0001',
    description: 'Flux paste',
    stock: '5',
    item_kind: 'CONSUMABLE',
    tracking_method: 'QUANTITY_FIFO',
  },
  {
    item_id: 'pos-1',
    item_code: 'POS0001',
    description: 'Phone case',
    stock: '5',
    item_kind: 'POS',
    tracking_method: 'QUANTITY_FIFO',
  },
];

function installApi(options: {
  detail?: any;
  consumables?: any[];
  searchPaths?: string[];
  attachCalls?: any[];
  removeCalls?: any[];
} = {}) {
  let detail = options.detail || { ...baseDetail, consumables: options.consumables ?? [] };
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/repairs' && method === 'GET') {
      return [{
        repair_id: 'r1',
        repair_no: 'REP-000001',
        status: detail.status,
        customer_name: 'Asha',
        contact_no: '0771234567',
        device_brand: 'Samsung',
        model: 'A15',
        date_in: '2026-12-16T10:00:00+05:30',
        outstanding: '0.00',
      }];
    }
    if (path === '/repairs/r1' && method === 'GET') {
      return { ...detail, consumables: [...(detail.consumables ?? [])] };
    }
    if (path.startsWith('/inventory/items/search')) {
      options.searchPaths?.push(path);
      return searchRows;
    }
    if (path === '/repairs/r1/consumable' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.attachCalls?.push({ path, body });
      detail = {
        ...detail,
        consumables: [
          ...(detail.consumables ?? []),
          {
            id: 'c-new',
            item_id: body.item_id,
            item_code: 'GLC0001',
            description: 'Flux paste',
            quantity: body.quantity,
            fifo_cost: '25.00',
            notes: null,
          },
        ],
      };
      return detail;
    }
    if (path === '/repairs/r1/consumable/c-new/remove' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.removeCalls?.push({ path, body });
      detail = { ...detail, consumables: (detail.consumables ?? []).filter((row: any) => row.id !== 'c-new') };
      return detail;
    }
    return {};
  });
}

async function openRepair(isAdmin = true) {
  render(<ModalProvider><RepairWorkspace isAdmin={isAdmin} onError={vi.fn()} /></ModalProvider>);
  await screen.findByText('REP-000001');
  fireEvent.click(screen.getByText('REP-000001').closest('button') as HTMLElement);
  await screen.findByText('Parts used');
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 8a Part G — repair consumable picker', () => {
  it('opens the picker, searches only consumables, attaches quantity and shows admin cost', async () => {
    const attachCalls: any[] = [];
    const searchPaths: string[] = [];
    installApi({ attachCalls, searchPaths });
    await openRepair(true);

    fireEvent.click(screen.getByRole('button', { name: 'Add Consumable' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add Consumable' });
    await within(dialog).findByText(/Flux paste/);
    expect(within(dialog).getByText('GLC0001')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Phone case/)).not.toBeInTheDocument();
    expect(searchPaths.some((path) => path.includes('kind=CONSUMABLE'))).toBe(true);

    const qty = within(dialog).getByLabelText('Quantity for GLC0001');
    fireEvent.change(qty, { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add GLC0001' }));

    await waitFor(() => expect(attachCalls).toHaveLength(1));
    expect(attachCalls[0].path).toBe('/repairs/r1/consumable');
    expect(attachCalls[0].body).toMatchObject({ item_id: 'cons-1', quantity: '2', notes: null });

    await screen.findByText(/Flux paste/);
    expect(screen.getByText(/Qty 2/)).toBeInTheDocument();
    expect(screen.getByText(/FIFO Rs\. 25\.00/)).toBeInTheDocument();
  });

  it('filters the picker search with the debounced query', async () => {
    const searchPaths: string[] = [];
    installApi({ searchPaths });
    await openRepair(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add Consumable' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add Consumable' });
    fireEvent.change(within(dialog).getByLabelText('Search consumables'), { target: { value: 'flux' } });
    await waitFor(
      () => expect(searchPaths.some((path) => path.includes('q=flux') && path.includes('kind=CONSUMABLE'))).toBe(true),
      { timeout: 2000 },
    );
  });

  it('hides FIFO cost from cashier while still showing consumables', async () => {
    installApi({
      detail: {
        ...baseDetail,
        consumables: [
          {
            id: 'c1',
            item_id: 'cons-1',
            item_code: 'GLC0001',
            description: 'Flux paste',
            quantity: '1',
            fifo_cost: '25.00',
            notes: null,
          },
        ],
      },
    });
    await openRepair(false);
    await screen.findByText(/Flux paste/);
    expect(screen.queryByText(/FIFO Rs\./)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Consumable' })).toBeInTheDocument();
  });

  it('removes a consumable with a required reason and updates the detail', async () => {
    const removeCalls: any[] = [];
    installApi({
      consumables: [
        {
          id: 'c-new',
          item_id: 'cons-1',
          item_code: 'GLC0001',
          description: 'Flux paste',
          quantity: '1',
          fifo_cost: '25.00',
          notes: null,
        },
      ],
      removeCalls,
    });
    await openRepair(true);
    await screen.findByText(/Flux paste/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    const reasonInput = await screen.findByPlaceholderText('Reason');
    fireEvent.change(reasonInput, { target: { value: 'added by mistake' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Consumable' }));

    await waitFor(() => expect(removeCalls).toHaveLength(1));
    expect(removeCalls[0].body).toEqual({ reason: 'added by mistake' });
    await waitFor(() => expect(screen.queryByText(/Flux paste/)).not.toBeInTheDocument());
  });

  it('hides Add and Remove consumable controls on delivered repairs', async () => {
    installApi({
      detail: {
        ...baseDetail,
        status: 'DELIVERED',
        consumables: [
          {
            id: 'c1',
            item_id: 'cons-1',
            item_code: 'GLC0001',
            description: 'Flux paste',
            quantity: '1',
            fifo_cost: '25.00',
            notes: null,
          },
        ],
      },
    });
    await openRepair(true);
    await screen.findByText(/Flux paste/);
    expect(screen.queryByRole('button', { name: 'Add Consumable' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });
});
