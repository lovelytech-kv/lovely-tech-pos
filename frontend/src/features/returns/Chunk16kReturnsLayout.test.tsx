import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../../hooks/useMyPermissions', () => ({
  useMyPermissions: () => ['RETURN_CREATE', 'SALE_CREATE'],
}));

import { api } from '../../api/client';
import { ReturnsWorkspace } from './ReturnsWorkspace';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/returns?')) {
      return {
        items: [
          {
            return_id: 'ret-1',
            return_no: 'RET-0001',
            entry_type: 'RETURN',
            exchange_no: null,
            return_datetime: '2026-12-24T09:00:00Z',
            original_sale_id: 'sale-1',
            invoice_no: 'INV-0001',
            customer_name: 'Nimal',
            customer_contact: '0771234567',
            cashier_name: 'Admin',
            item_count: 1,
            items_summary: 'Samsung A06',
            refund_total: '3469050.00',
            return_charge: '0.00',
            paid_total: '0.00',
            remaining_refund: '3469050.00',
            refund_status: 'UNPAID',
            refund_methods: [],
            status: 'COMPLETED',
            reason: 'Customer changed mind',
          },
        ],
        total: 1,
        has_more: false,
        summary: {
          total_count: 1,
          return_count: 1,
          exchange_count: 0,
          total_refunded: '3469050.00',
          pending_refund: '3469050.00',
        },
      };
    }
    if (path.startsWith('/exchanges')) return [];
    if (path === '/returns/ret-1') {
      return {
        return_id: 'ret-1',
        return_no: 'RET-0001',
        entry_type: 'RETURN',
        return_datetime: '2026-12-24T09:00:00Z',
        original_sale_id: 'sale-1',
        invoice_no: 'INV-0001',
        customer_name: 'Nimal',
        customer_contact: '0771234567',
        cashier_name: 'Admin',
        refund_total: '3469050.00',
        return_charge: '0.00',
        paid_total: '0.00',
        remaining_refund: '3469050.00',
        status: 'COMPLETED',
        reason: 'Customer changed mind',
        version: 1,
        lines: [],
      };
    }
    if (path === '/returns/ret-1/refund-payments') return [];
    return {};
  });
});

afterEach(() => cleanup());

describe('Chunk 16k — ReturnsWorkspace full-width layout', () => {
  it('renders full-width .ret-workspace without conflicting 2-column .workspace class', async () => {
    const { container } = render(
      <ModalProvider>
        <ReturnsWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    expect(await screen.findByText('RET-0001')).toBeInTheDocument();
    const root = container.querySelector('section.ret-workspace');
    expect(root).not.toBeNull();
    expect(root?.classList.contains('workspace')).toBe(false);

    // Header actions
    expect(screen.getByRole('button', { name: /Process Exchange/i })).toHaveClass('btn-secondary', 'btn-md');
    expect(screen.getByRole('button', { name: /Create Return/i })).toHaveClass('btn-primary', 'btn-md');

    // Compact KPI strip with long currency values
    expect(screen.getByText('Total records')).toBeInTheDocument();
    expect(screen.getByText('Total refunded')).toBeInTheDocument();
    expect(screen.getByText('Pending refund')).toBeInTheDocument();
    expect(screen.getByText('Recent exchanges')).toBeInTheDocument();
    expect(screen.getAllByText(/3,469,050\.00/).length).toBeGreaterThanOrEqual(2);

    // Tab switching
    fireEvent.click(screen.getByRole('tab', { name: /Exchanges/i }));
    expect(await screen.findByText('Exchange history')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Returns/i }));
    expect(await screen.findByText('RET-0001')).toBeInTheDocument();

    // Row click still opens the detail drawer
    fireEvent.click(screen.getByRole('row', { name: 'View return RET-0001' }));
    expect(await screen.findByText('RETURN DETAIL')).toBeInTheDocument();
  });
});
