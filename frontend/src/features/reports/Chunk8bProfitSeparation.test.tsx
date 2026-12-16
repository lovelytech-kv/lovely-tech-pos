import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ProfitSeparationPanel, type ProfitSeparationReport } from './ProfitSeparationPanel';
import { ReportsTab } from '../pos/POSHome';

const apiMock = vi.mocked(api);

const sampleReport: ProfitSeparationReport = {
  date_from: '2026-12-01',
  date_to: '2026-12-16',
  accessories: { revenue: '600.00', cost: '300.00', profit: '300.00', line_count: 1 },
  phones: { revenue: '1500.00', cost: '1000.00', profit: '500.00', line_count: 1 },
  repair: {
    revenue: '500.00', parts_cost: '100.00', consumables_cost: '60.00',
    profit: '340.00', repair_count: 1,
  },
  consumables: { cost: '60.00', attach_count: 1 },
  damage_loss: { cost: '40.00', record_count: 1 },
  total: { revenue: '2600.00', cost: '1500.00', profit: '1100.00' },
};

const zeroReport: ProfitSeparationReport = {
  date_from: '2020-01-01',
  date_to: '2020-01-31',
  accessories: { revenue: '0.00', cost: '0.00', profit: '0.00', line_count: 0 },
  phones: { revenue: '0.00', cost: '0.00', profit: '0.00', line_count: 0 },
  repair: {
    revenue: '0.00', parts_cost: '0.00', consumables_cost: '0.00',
    profit: '0.00', repair_count: 0,
  },
  consumables: { cost: '0.00', attach_count: 0 },
  damage_loss: { cost: '0.00', record_count: 0 },
  total: { revenue: '0.00', cost: '0.00', profit: '0.00' },
};

function installApi(report: ProfitSeparationReport = sampleReport, calls?: any[]) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/reports/profit-separation' && (init?.method ?? 'GET') === 'POST') {
      calls?.push({ path, body: JSON.parse(String(init?.body)) });
      return report;
    }
    if (path.startsWith('/reports/sales-summary')) return {};
    if (path.startsWith('/reports/comparison')) return { current: {}, previous: {} };
    if (path.startsWith('/reports/sales')) return [];
    if (path.startsWith('/reports/cashiers')) return [];
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 8b Part B — Profit Separation panel', () => {
  it('is visible to admin and hidden from cashier', () => {
    const { unmount } = render(<ProfitSeparationPanel isAdmin onError={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Profit Separation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run Report' })).toBeInTheDocument();
    unmount();

    render(<ProfitSeparationPanel isAdmin={false} onError={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: 'Profit Separation' })).not.toBeInTheDocument();
  });

  it('wires into ReportsTab for admin only', async () => {
    installApi();
    const { unmount } = render(<ReportsTab isAdmin onError={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Profit Separation' })).toBeInTheDocument();
    unmount();

    installApi();
    render(<ReportsTab isAdmin={false} onError={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: 'Profit Separation' })).not.toBeInTheDocument();
  });

  it('runs with the selected date range and renders all section values', async () => {
    const calls: any[] = [];
    installApi(sampleReport, calls);
    const onError = vi.fn();
    render(<ProfitSeparationPanel isAdmin onError={onError} />);

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-12-16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));

    await screen.findByText('Total Business Profit: Rs. 1100.00');
    expect(onError).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ date_from: '2026-12-01', date_to: '2026-12-16' });

    const accessoriesRow = screen.getByText('Accessories').closest('tr') as HTMLElement;
    const accessoriesCells = within(accessoriesRow).getAllByRole('cell');
    expect(accessoriesCells[1]).toHaveTextContent('Rs. 600.00');
    expect(accessoriesCells[2]).toHaveTextContent('Rs. 300.00');
    expect(accessoriesCells[3]).toHaveTextContent('Rs. 300.00');

    const phonesRow = screen.getByText('Phones').closest('tr') as HTMLElement;
    const phonesCells = within(phonesRow).getAllByRole('cell');
    expect(phonesCells[1]).toHaveTextContent('Rs. 1500.00');
    expect(phonesCells[2]).toHaveTextContent('Rs. 1000.00');

    const repairRow = screen.getByText('Repair').closest('tr') as HTMLElement;
    const repairCells = within(repairRow).getAllByRole('cell');
    expect(repairCells[1]).toHaveTextContent('Rs. 500.00');
    // Repair cost = parts 100 + consumables 60.
    expect(repairCells[2]).toHaveTextContent('Rs. 160.00');
    expect(repairCells[3]).toHaveTextContent('Rs. 340.00');
  });

  it('shows the correct total row arithmetic and title card', async () => {
    installApi(sampleReport);
    render(<ProfitSeparationPanel isAdmin onError={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));
    await screen.findByText('Total Business Profit: Rs. 1100.00');

    const totalRow = screen.getByText('TOTAL').closest('tr') as HTMLElement;
    // revenue 600 + 1500 + 500; cost 300 + 1000 + 100 + 60 + 40; profit 300 + 500 + 340 - 40
    expect(within(totalRow).getByText('Rs. 2600.00')).toBeInTheDocument();
    expect(within(totalRow).getByText('Rs. 1500.00')).toBeInTheDocument();
    expect(within(totalRow).getByText('Rs. 1100.00')).toBeInTheDocument();
  });

  it('shows consumables and damage/loss as informational breakdown rows and hints', async () => {
    installApi(sampleReport);
    render(<ProfitSeparationPanel isAdmin onError={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));
    await screen.findByText('Total Business Profit: Rs. 1100.00');

    const consumablesRow = screen.getByText('Consumables (of which)').closest('tr') as HTMLElement;
    expect(within(consumablesRow).getAllByText('—')).toHaveLength(2);
    expect(within(consumablesRow).getByText('Rs. 60.00')).toBeInTheDocument();

    const damageRow = screen.getByText('Damage / Loss').closest('tr') as HTMLElement;
    expect(within(damageRow).getAllByText('—')).toHaveLength(2);
    expect(within(damageRow).getByText('Rs. 40.00')).toBeInTheDocument();

    expect(
      screen.getByText(/Consumables: Rs\. 60\.00 \(attached 1 times\) · Damage\/Loss: Rs\. 40\.00 \(1 records\)/),
    ).toBeInTheDocument();
  });

  it('renders a clean zero state for an empty range', async () => {
    installApi(zeroReport);
    render(<ProfitSeparationPanel isAdmin onError={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2020-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));

    await screen.findByText('No data for selected range');
    expect(screen.getByText('Total Business Profit: Rs. 0.00')).toBeInTheDocument();
    expect(screen.queryByText('TOTAL')).not.toBeInTheDocument();
  });

  it('rejects an invalid date range without calling the API', async () => {
    installApi(sampleReport);
    const onError = vi.fn();
    render(<ProfitSeparationPanel isAdmin onError={onError} />);
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-16' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Report' }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith('End date must be on or after the start date'));
    expect(apiMock).not.toHaveBeenCalledWith('/reports/profit-separation', expect.anything());
  });
});
