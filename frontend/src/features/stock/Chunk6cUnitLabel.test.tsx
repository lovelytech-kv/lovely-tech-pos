import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../../lib/printHtml', () => ({
  printHtml: vi.fn().mockResolvedValue(true),
}));

import { api } from '../../api/client';
import { printHtml } from '../../lib/printHtml';
import { StockMovements } from './StockMovements';
import { unitLabelHTML } from './unitLabel';

const apiMock = vi.mocked(api);
const printMock = vi.mocked(printHtml);

const movementPage = {
  rows: [],
  total: 0,
  limit: 200,
  offset: 0,
  summary: { total_in: 0, total_out: 0, net: 0 },
  movement_types: [],
};

const serialRows = [
  {
    serialized_unit_id: 'u1',
    serial_number: 'DSP00001',
    status: 'IN_STOCK',
    item_id: 'i1',
    item_code: 'SKU-1',
    description: 'Item one',
    tracking_method: 'INDIVIDUAL_UNIT',
  },
  {
    serialized_unit_id: 'u2',
    serial_number: 'IMEI123456',
    status: 'IN_STOCK',
    item_id: 'i2',
    item_code: 'SKU-2',
    description: 'Phone two',
    tracking_method: 'IMEI',
  },
  {
    serialized_unit_id: 'u3',
    serial_number: 'LEGACY1',
    status: 'IN_STOCK',
    item_id: 'i3',
    item_code: 'SKU-3',
    description: 'Legacy count',
    tracking_method: 'QUANTITY_FIFO',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  printMock.mockResolvedValue(true);
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/inventory/movements')) return movementPage;
    if (path.startsWith('/inventory/serialized/search')) return serialRows;
    return [];
  });
});

afterEach(() => cleanup());

describe('Chunk 6c Part E — unit label printing', () => {
  it('builds a 40mm x 20mm label with unit code, SKU and description', () => {
    const html = unitLabelHTML([{ serial_number: 'DSP00001', item_code: 'SKU-1', description: 'Item one' }]);
    expect(html).toContain('DSP00001');
    expect(html).toContain('SKU-1');
    expect(html).toContain('Item one');
    expect(html).toContain('@page { size: 40mm 20mm');
    expect(html).toContain('width: 40mm; height: 20mm');
    expect(html).not.toContain('<script');
  });

  it('shows Print label for INDIVIDUAL_UNIT and IMEI units and prints via the hidden-iframe helper', async () => {
    const openSpy = vi.spyOn(window, 'open');
    render(<StockMovements onError={vi.fn()} />);
    await waitFor(() => expect(apiMock).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('tab', { name: 'Serialized Units' }));
    fireEvent.change(screen.getByPlaceholderText('Search IMEI / Serial / barcode'), { target: { value: 'DSP' } });
    fireEvent.click(screen.getByRole('button', { name: /Find Serial/i }));
    await screen.findByText(/DSP00001/);

    const printButtons = screen.getAllByRole('button', { name: 'Print label' });
    expect(printButtons).toHaveLength(2);
    const legacyRow = screen.getByText(/LEGACY1/).closest('.stock-row') as HTMLElement;
    expect(within(legacyRow).queryByRole('button', { name: 'Print label' })).not.toBeInTheDocument();

    fireEvent.click(within(screen.getByText(/IMEI123456/).closest('.stock-row') as HTMLElement).getByRole('button', { name: 'Print label' }));
    await waitFor(() => expect(printMock).toHaveBeenCalledTimes(1));
    expect(printMock.mock.calls[0][0]).toContain('IMEI123456');
    expect(printMock.mock.calls[0][0]).toContain('SKU-2');
    expect(printMock.mock.calls[0][0]).toContain('Phone two');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('bulk prints only the selected units', async () => {
    render(<StockMovements onError={vi.fn()} />);
    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: 'Serialized Units' }));
    fireEvent.change(screen.getByPlaceholderText('Search IMEI / Serial / barcode'), { target: { value: 'DSP' } });
    fireEvent.click(screen.getByRole('button', { name: /Find Serial/i }));
    await screen.findByText(/DSP00001/);

    fireEvent.click(screen.getByLabelText('Select DSP00001'));
    fireEvent.click(screen.getByRole('button', { name: 'Print labels' }));
    await waitFor(() => expect(printMock).toHaveBeenCalledTimes(1));
    const html = printMock.mock.calls[0][0];
    expect(html).toContain('DSP00001');
    expect(html).toContain('SKU-1');
    expect(html).toContain('Item one');
    expect(html).not.toContain('IMEI123456');
  });
});
