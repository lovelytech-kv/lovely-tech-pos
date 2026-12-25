import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  payments: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/repairs') && !path.startsWith('/repairs/r1') && method === 'GET') {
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
    if (path === '/repairs/r1' && method === 'GET') return baseDetail;
    return [];
  });
});

afterEach(() => cleanup());

describe('Chunk 16l — consumables removed from repair UI (backend retained)', () => {
  it('does not render Add Consumable button or Consumables section in repair detail', async () => {
    render(<ModalProvider><RepairWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    await screen.findByText('REP-000001');
    fireEvent.click(screen.getByText('REP-000001').closest('button') as HTMLElement);
    await screen.findByText('Parts used');

    expect(screen.queryByRole('button', { name: 'Add Consumable' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Consumables' })).not.toBeInTheDocument();
  });
});
