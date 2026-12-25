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

const partItems = [
  {
    item_id: 'part-iu',
    item_code: 'PART-1',
    description: 'Unit screen',
    stock: '3',
    tracking_method: 'INDIVIDUAL_UNIT',
    is_serialized: true,
  },
  {
    item_id: 'part-imei',
    item_code: 'PART-2',
    description: 'IMEI panel',
    stock: '2',
    tracking_method: 'IMEI',
    is_serialized: true,
  },
  {
    item_id: 'part-qf',
    item_code: 'PART-3',
    description: 'Cable',
    stock: '5',
    tracking_method: 'QUANTITY_FIFO',
    is_serialized: false,
  },
];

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
  payments: [],
};

function installApi(options: {
  detail?: any;
  partCalls?: any[];
  unitsRequests?: string[];
} = {}) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/repairs' && method === 'GET') {
      return [{
        repair_id: 'r1',
        repair_no: 'REP-000001',
        status: 'CHECKING',
        customer_name: 'Asha',
        contact_no: '0771234567',
        device_brand: 'Samsung',
        model: 'A15',
        date_in: '2026-12-16T10:00:00+05:30',
        outstanding: '0.00',
      }];
    }
    if (path === '/repairs/r1' && method === 'GET') {
      return options.detail || baseDetail;
    }
    if (path.startsWith('/inventory/items/search')) return partItems;
    if (path.startsWith('/inventory/items/part-iu/available-units')) {
      options.unitsRequests?.push(path);
      return units;
    }
    if (path.startsWith('/inventory/items/') && path.includes('/available-units')) {
      options.unitsRequests?.push(path);
      return units;
    }
    if (path.startsWith('/repairs/r1/part') && method === 'POST') {
      options.partCalls?.push({ path, body: JSON.parse(String(init?.body)) });
      return { part_id: 'new-part', quantity: '1', charge_amount: '0', serialized_unit_id: null };
    }
    return {};
  });
}

async function openRepairWithParts(isAdmin = true) {
  render(<ModalProvider><RepairWorkspace isAdmin={isAdmin} onError={vi.fn()} /></ModalProvider>);
  await screen.findByText('REP-000001');
  fireEvent.click(screen.getByText('REP-000001').closest('button') as HTMLElement);
  await screen.findByText('Parts used');
  const searchInput = screen.getByLabelText('Search repair part');
  fireEvent.focus(searchInput);
  fireEvent.change(searchInput, { target: { value: 'part' } });
  await waitFor(() => expect(screen.getByRole('option', { name: /PART-1/i })).toBeInTheDocument(), { timeout: 2000 });
}

function selectPart(value: string) {
  const options = screen.getAllByRole('option');
  const labelMap: Record<string, string> = {
    'part-iu': 'PART-1',
    'part-imei': 'PART-2',
    'part-qf': 'PART-3',
  };
  const match = labelMap[value] ?? value;
  const target = options.find((el) => el.textContent?.includes(match));
  if (!target) throw new Error(`Part option not found for ${value}`);
  fireEvent.mouseDown(target);
}

function pickerRow(code: string): HTMLElement {
  return screen.getByText(code).closest('.unit-picker-row') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  installApi();
});

afterEach(() => cleanup());

describe('Chunk 6c Part D — repair part unit picker', () => {
  it('opens the unit picker for INDIVIDUAL_UNIT items and attaches the selected unit', async () => {
    const partCalls: any[] = [];
    installApi({ partCalls });
    await openRepairWithParts();
    selectPart('part-iu');
    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));

    await screen.findByText('DSP00001');
    fireEvent.click(within(pickerRow('DSP00001')).getByRole('button', { name: 'Select' }));
    expect(screen.getByText('DSP00001')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));
    await waitFor(() => expect(partCalls).toHaveLength(1));
    expect(partCalls[0].path).toBe('/repairs/r1/part');
    expect(partCalls[0].body.serialized_unit_id).toBe('u-fifo');
    expect(partCalls[0].body.quantity).toBe('1');
    expect(partCalls[0].body.admin_override).toBeUndefined();
  });

  it('shows an inline error and no picker for IMEI-tracked items', async () => {
    const unitsRequests: string[] = [];
    installApi({ unitsRequests });
    await openRepairWithParts();
    selectPart('part-imei');

    expect(screen.getByText('IMEI-tracked items cannot be used as repair parts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use Part' })).toBeDisabled();
    expect(screen.queryByText('DSP00001')).not.toBeInTheDocument();
    expect(unitsRequests.some((path) => path.includes('part-imei'))).toBe(false);
  });

  it('leaves QUANTITY_FIFO items on the existing flow', async () => {
    const partCalls: any[] = [];
    installApi({ partCalls });
    await openRepairWithParts();
    selectPart('part-qf');
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));

    await waitFor(() => expect(partCalls).toHaveLength(1));
    expect(partCalls[0].body.item_id).toBe('part-qf');
    expect(partCalls[0].body.quantity).toBe('2');
    expect(partCalls[0].body.serialized_unit_id).toBeUndefined();
    expect(screen.queryByText('DSP00001')).not.toBeInTheDocument();
  });

  it('warns for a non-FIFO cashier unit without an override control', async () => {
    installApi();
    await openRepairWithParts(false);
    selectPart('part-iu');
    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));
    await screen.findByText('DSP00001');
    fireEvent.click(within(pickerRow('DSP00003')).getByRole('button', { name: 'Select' }));

    expect(screen.getByText('This unit is not the FIFO-next unit.')).toBeInTheDocument();
    expect(screen.queryByText('Continue with override')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select FIFO-next unit instead' })).toBeInTheDocument();
  });

  it('shows FIFO warning and sends admin override with re-auth for non-FIFO units', async () => {
    const partCalls: any[] = [];
    installApi({ partCalls });
    await openRepairWithParts();
    selectPart('part-iu');
    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));
    await screen.findByText('DSP00001');
    fireEvent.click(within(pickerRow('DSP00003')).getByRole('button', { name: 'Select' }));

    expect(screen.getByText('This unit is not the FIFO-next unit.')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Continue with override'));
    fireEvent.change(screen.getByLabelText('Override reason'), { target: { value: 'Newer batch requested' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use Part' }));

    const dialog = await screen.findByRole('dialog', { name: /Admin re-authentication/ });
    fireEvent.change(within(dialog).getByPlaceholderText('Password'), { target: { value: 'secret' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use Part' }));

    await waitFor(() => expect(partCalls).toHaveLength(1));
    expect(partCalls[0].path).toBe('/repairs/r1/part?admin_password=secret');
    expect(partCalls[0].body.serialized_unit_id).toBe('u-new');
    expect(partCalls[0].body.admin_override).toBe(true);
    expect(partCalls[0].body.override_reason).toBe('Newer batch requested');
  });

  it('shows the attached serialized unit code on the repair detail screen', async () => {
    installApi({
      detail: {
        ...baseDetail,
        parts: [{
          id: 'rp1',
          item_id: 'part-iu',
          item_code: 'PART-1',
          description: 'Unit screen',
          quantity: '1',
          charge_amount: '100',
          fifo_cost: null,
          status: 'USED',
          notes: null,
          serialized_unit_id: 'u7',
          serial_number: 'DSP00007',
        }],
      },
    });
    render(<ModalProvider><RepairWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    await screen.findByText('REP-000001');
    fireEvent.click(screen.getByText('REP-000001').closest('button') as HTMLElement);
    await screen.findByText('Parts used');
    expect(screen.getByText('PART-1')).toBeInTheDocument();
    expect(screen.getByText('DSP00007')).toBeInTheDocument();
  });
});
