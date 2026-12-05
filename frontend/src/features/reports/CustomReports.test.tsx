import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ModalProvider } from '../../ui/modals';
import { CustomReports } from './CustomReports';

const apiMock = vi.mocked(api);

const saved = {
  report_id: 'r1',
  name: 'Active stock snapshot',
  description: 'Current stock with sale price',
  report_type: 'ITEMS',
  columns: ['item_code', 'description', 'stock'],
  filters: { active: 'true' },
  created_by: 'u1',
  created_by_name: 'Owner',
  created_at: '2026-12-05T10:00:00+05:30',
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(((path: string, options?: { method?: string }) => {
    if (path === '/reports/custom' && (!options?.method || options.method === 'GET')) {
      return Promise.resolve([saved]);
    }
    if (path === '/reports/custom' && options?.method === 'POST') {
      return Promise.resolve({ ...saved, report_id: 'r2', name: 'New report' });
    }
    if (path.startsWith('/reports/custom/run')) {
      return Promise.resolve({
        report_id: 'r1',
        name: saved.name,
        report_type: 'ITEMS',
        columns: [
          { key: 'item_code', label: 'Item Code' },
          { key: 'description', label: 'Description' },
          { key: 'stock', label: 'Stock' },
        ],
        filters: saved.filters,
        rows: [{ item_code: 'PHN-01', description: 'Samsung Galaxy A15', stock: '4' }],
        row_count: 1,
        truncated: false,
        from: '2026-12-01',
        to: '2026-12-05',
      });
    }
    return Promise.resolve({});
  }) as typeof api);
});

afterEach(() => cleanup());

function renderReports(isAdmin = true) {
  return render(
    <ModalProvider>
      <CustomReports isAdmin={isAdmin} onError={vi.fn()} />
    </ModalProvider>,
  );
}

describe('Custom report builder', () => {
  it('is Admin-only in the UI', () => {
    renderReports(false);
    expect(screen.getByText('Admin only')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('lists saved templates and runs a report into a table', async () => {
    renderReports();
    await waitFor(() => expect(screen.getByText('Active stock snapshot')).toBeInTheDocument());
    expect(screen.getByText('3 columns')).toBeInTheDocument();
    expect(screen.getByText('Saved by Owner')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Run'));
    const dialog = screen.getByRole('dialog', { name: 'Run Active stock snapshot' });
    fireEvent.click(within(dialog).getByText('Run Report'));

    await waitFor(() => expect(screen.getByText('PHN-01')).toBeInTheDocument());
    expect(screen.getByText(/1 rows/)).toBeInTheDocument();
    expect(screen.getByText('Samsung Galaxy A15')).toBeInTheDocument();
  });

  it('builds a whitelisted report and posts the selected columns', async () => {
    renderReports();
    await waitFor(() => expect(screen.getByText('Active stock snapshot')).toBeInTheDocument());

    fireEvent.click(screen.getByText('New Report'));
    const dialog = screen.getByRole('dialog', { name: 'New custom report' });

    fireEvent.change(within(dialog).getByLabelText('Report name'), { target: { value: 'My items report' } });
    fireEvent.change(within(dialog).getByLabelText('Report type'), { target: { value: 'ITEMS' } });
    expect(within(dialog).getByText('6 of 10 selected')).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Text search'), { target: { value: 'Samsung' } });
    fireEvent.click(within(dialog).getByText('Save Report'));

    await waitFor(() => {
      const post = apiMock.mock.calls.find(([path, options]) => path === '/reports/custom' && (options as any)?.method === 'POST');
      expect(post).toBeTruthy();
      const body = JSON.parse((post![1] as any).body);
      expect(body.name).toBe('My items report');
      expect(body.report_type).toBe('ITEMS');
      expect(body.columns).toEqual(['item_code', 'description', 'brand', 'model', 'stock', 'sale_price']);
      expect(body.filters).toEqual({ search: 'Samsung' });
    });
  });
});
