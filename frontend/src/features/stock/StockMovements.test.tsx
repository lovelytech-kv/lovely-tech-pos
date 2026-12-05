import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { StockMovements } from './StockMovements';

const apiMock = vi.mocked(api);

const page = {
  rows: [
    {
      movement_id: 'm1',
      occurred_at: '2026-12-05T10:15:00+05:30',
      item_id: 'i1',
      item_code: 'PHN-01',
      description: 'Samsung Galaxy A15',
      movement_type: 'SALE',
      movement_label: 'Sale Out',
      tone: 'out',
      direction: 'OUT',
      quantity_delta: '-1.00',
      reference: 'LVT-001',
      user: 'Cashier One',
      reason: '',
    },
    {
      movement_id: 'm2',
      occurred_at: '2026-12-04T09:00:00+05:30',
      item_id: 'i2',
      item_code: 'CHR-02',
      description: 'USB-C charger',
      movement_type: 'STOCK_ADJUSTMENT',
      movement_label: 'Physical Adjustment',
      tone: 'adjust',
      direction: 'IN',
      quantity_delta: '3.00',
      reference: 'STOCK-ADJ',
      user: 'Owner',
      reason: 'Physical count correction',
    },
  ],
  total: 2,
  limit: 200,
  offset: 0,
  summary: { total_in: '3.00', total_out: '1.00', net: '2.00' },
  movement_types: [
    { value: 'SALE', label: 'Sale Out' },
    { value: 'STOCK_ADJUSTMENT', label: 'Physical Adjustment' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(((path: string) => {
    if (path.startsWith('/inventory/movements')) return Promise.resolve(page);
    return Promise.resolve([]);
  }) as typeof api);
});

afterEach(() => cleanup());

describe('Stock movements audit view', () => {
  it('renders movement type, signed quantity, reference, user and reason', async () => {
    render(<StockMovements onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('PHN-01')).toBeInTheDocument());

    const saleRow = screen.getByText('PHN-01').closest('tr') as HTMLElement;
    expect(within(saleRow).getByText('Sale Out')).toBeInTheDocument();
    expect(within(saleRow).getByText('-1.00')).toBeInTheDocument();
    expect(within(saleRow).getByText('LVT-001')).toBeInTheDocument();
    expect(within(saleRow).getByText('Cashier One')).toBeInTheDocument();

    const adjustmentRow = screen.getByText('CHR-02').closest('tr') as HTMLElement;
    expect(within(adjustmentRow).getByText('+3.00')).toBeInTheDocument();
    expect(within(adjustmentRow).getByText('Physical count correction')).toBeInTheDocument();

    expect(screen.getByText('Total In')).toBeInTheDocument();
    expect(screen.getByText('Total Out')).toBeInTheDocument();
  });

  it('re-queries with the selected movement type when filters are applied', async () => {
    render(<StockMovements onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('PHN-01')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Movement Type'), { target: { value: 'SALE' } });
    fireEvent.click(screen.getByText('Apply'));

    await waitFor(() => {
      const calls = apiMock.mock.calls.map((call) => String(call[0]));
      expect(calls.some((path) => path.includes('movement_type=SALE'))).toBe(true);
    });
  });
});
