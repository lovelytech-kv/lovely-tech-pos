import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';
import { ThemeProvider, useTheme } from '../../theme/ThemeProvider';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { RepairForm } from './RepairForm';
import { RepairWorkspace } from './RepairWorkspace';
import { RepairHistory } from './RepairHistory';
import { WarrantyWorkspace } from '../warranty/WarrantyWorkspace';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => cleanup());

describe('Chunk 16l — Default accent blue', () => {
  function AccentReader() {
    const { accent } = useTheme();
    return <span data-testid="accent-val">{accent}</span>;
  }

  it('defaults to modern blue #2563eb (rgb 37, 99, 235) when no accent is stored', () => {
    render(
      <ThemeProvider>
        <AccentReader />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('accent-val')).toHaveTextContent('#2563eb');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#2563eb');
    expect(document.documentElement.style.getPropertyValue('--accent-rgb')).toBe('37, 99, 235');
  });

  it('preserves stored user accent preference', () => {
    localStorage.setItem('ltpos_accent', '#16a34a');
    render(
      <ThemeProvider>
        <AccentReader />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('accent-val')).toHaveTextContent('#16a34a');
  });
});

describe('Chunk 16l — RepairForm invoice ref, no warranty, phone lookup', () => {
  it('captures manual invoice ref, omits warranty input, and sends customer_id when selected', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/customers?q=')) {
        return [{
          customer_id: 'cust-123',
          name: 'Nimal Perera',
          contact_no: '+94770290008',
          contact_no_normalized: '+94770290008',
        }];
      }
      if (path === '/repairs' && init?.method === 'POST') {
        return { repair_id: 'rep-1', repair_no: 'REP-000100' };
      }
      return [];
    });

    render(<RepairForm />);
    expect(screen.queryByLabelText(/Warranty Period/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Device Brand'), { target: { value: 'Apple' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'iPhone 13' } });
    fireEvent.change(screen.getByLabelText('Reported Fault'), { target: { value: 'Screen cracked' } });
    fireEvent.change(screen.getByLabelText('Manual Invoice Ref (optional)'), { target: { value: '  M-INV-99  ' } });
    fireEvent.change(screen.getByLabelText('Contact No.'), { target: { value: '0770290008' } });

    const option = await screen.findByText('Nimal Perera', {}, { timeout: 2000 });
    fireEvent.mouseDown(option);

    expect(screen.getByLabelText('Customer Name')).toHaveValue('Nimal Perera');
    expect(screen.getByLabelText('Contact No.')).toHaveValue('077 029 0008');

    fireEvent.click(screen.getByRole('button', { name: 'Create Repair Job' }));
    await waitFor(() => {
      const postCall = apiMock.mock.calls.find(([p, i]) => p === '/repairs' && i?.method === 'POST');
      expect(postCall).toBeTruthy();
      const body = JSON.parse(String(postCall![1]?.body));
      expect(body.repair_invoice_ref).toBe('M-INV-99');
      expect(body.customer_id).toBe('cust-123');
      expect(body.warranty_period).toBeUndefined();
    });
  });
});

describe('Chunk 16l — RepairWorkspace complete & handover flow', () => {
  it('defaults part charge to sale_price and supports Repair Complete -> Handover Complete', async () => {
    let status = 'CHECKING';
    let version = 1;
    const calls: Array<{ path: string; body: any }> = [];

    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method === 'POST') calls.push({ path, body });

      if (path.startsWith('/repairs') && !path.startsWith('/repairs/r1') && method === 'GET') {
        return [{
          repair_id: 'r1',
          repair_no: 'REP-000001',
          repair_invoice_ref: 'BILL-55',
          status,
          customer_name: 'Asha',
          contact_no: '+94770290008',
          device_brand: 'Samsung',
          model: 'A15',
          date_in: '2026-12-20T10:00:00Z',
          total_amount: '2500.00',
          final_amount: '2500.00',
          outstanding: '2500.00',
          version,
        }];
      }
      if (path === '/repairs/r1' && method === 'GET') {
        return {
          repair_id: 'r1',
          repair_no: 'REP-000001',
          repair_invoice_ref: 'BILL-55',
          status,
          version,
          customer_name: 'Asha',
          contact_no: '+94770290008',
          device_brand: 'Samsung',
          model: 'A15',
          date_in: '2026-12-20T10:00:00Z',
          labour_amount: '500.00',
          final_amount: '2500.00',
          total_amount: '2500.00',
          outstanding: '2500.00',
          parts: [{
            id: 'p1',
            item_id: 'i1',
            item_code: 'LCD-1',
            description: 'Display',
            quantity: '1',
            charge_amount: '2000.00',
            fifo_cost: '1000.00',
            status: 'USED',
          }],
          payments: [],
        };
      }
      if (path === '/repairs/r1/timeline') return [];
      if (path.startsWith('/inventory/items/search')) {
        return [{
          item_id: 'i2',
          item_code: 'BAT-1',
          description: 'Battery',
          sale_price: '1800.00',
          stock: '4',
          tracking_method: 'QUANTITY_FIFO',
        }];
      }
      if (path === '/repairs/r1/finalize') {
        version += 1;
        return { repair_id: 'r1' };
      }
      if (path === '/repairs/r1/status') {
        status = body.status;
        version += 1;
        return { repair_id: 'r1', status };
      }
      if (path === '/repairs/r1/payment') {
        version += 1;
        return { payment_id: 'pay-1' };
      }
      if (path.startsWith('/repairs/r1/deliver')) {
        status = 'DELIVERED';
        version += 1;
        return { repair_id: 'r1', status: 'DELIVERED' };
      }
      return [];
    });

    render(<ModalProvider><RepairWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    await screen.findByText('REP-000001');
    // Phone formatted nicely in local format
    expect(screen.getByText('077 029 0008')).toBeInTheDocument();
    // Invoice ref displayed on card
    expect(screen.getByText(/BILL-55/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('REP-000001').closest('button') as HTMLElement);
    await screen.findByRole('button', { name: 'Repair Complete' });

    // Selecting a part defaults Customer charge to sale_price (1800.00)
    const searchInput = screen.getByLabelText('Search repair part');
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'bat' } });
    const option = await screen.findByRole('option', { name: /Battery/i }, { timeout: 2000 });
    fireEvent.mouseDown(option);
    expect(screen.getByLabelText('Customer charge')).toHaveValue('1800.00');

    // Click Repair Complete -> finalize + status READY
    fireEvent.click(screen.getByRole('button', { name: 'Repair Complete' }));
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/repairs/r1/finalize')).toBe(true);
      expect(calls.some((c) => c.path === '/repairs/r1/status' && c.body.status === 'READY')).toBe(true);
    });

    // Now Handover Complete panel should appear
    await screen.findByRole('button', { name: 'Handover Complete' });
    fireEvent.change(screen.getByLabelText('Warranty Period'), { target: { value: '90 DAYS' } });
    fireEvent.click(screen.getByRole('button', { name: 'Handover Complete' }));

    await waitFor(() => {
      expect(calls.some((c) => c.path === '/repairs/r1/payment' && c.body.amount === '2500.00')).toBe(true);
      const deliverCall = calls.find((c) => c.path.startsWith('/repairs/r1/deliver'));
      expect(deliverCall).toBeTruthy();
      expect(deliverCall!.body.warranty_period).toBe('90 DAYS');
    });
  });
});

describe('Chunk 16l — RepairHistory & Warranty Repair Warranties tab', () => {
  it('renders paginated terminal repairs in RepairHistory with formatted phone', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/repairs?')) {
        return {
          items: [{
            repair_id: 'rh1',
            repair_no: 'REP-000050',
            repair_invoice_ref: 'HIST-7',
            status: 'DELIVERED',
            customer_name: 'Kamal',
            contact_no: '+94712290008',
            device_brand: 'Xiaomi',
            model: 'Note 12',
            hand_over_date: '2026-12-10',
            final_amount: '4500.00',
            outstanding: '0.00',
          }],
          total: 1,
          limit: 50,
          offset: 0,
          has_more: false,
        };
      }
      return [];
    });

    render(<ModalProvider><RepairHistory onError={vi.fn()} /></ModalProvider>);
    await screen.findByText('REP-000050', {}, { timeout: 2000 });
    expect(screen.getByText(/HIST-7/)).toBeInTheDocument();
    expect(screen.getByText('071 229 0008')).toBeInTheDocument();
  });

  it('shows Repair Warranties tab in WarrantyWorkspace with Create Claim action for active warranty', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/repairs/warranties/claims')) {
        return [];
      }
      if (path.startsWith('/repairs/warranties')) {
        return [{
          repair_warranty_id: 'rw1',
          repair_id: 'r9',
          repair_no: 'REP-000099',
          repair_invoice_ref: 'RW-INV-1',
          customer_name: 'Sunil',
          contact_no: '+94770290008',
          device_brand: 'Samsung',
          model: 'S23',
          device_imei: '111222333444555',
          warranty_period: '90 DAYS',
          start_date: '2026-12-01',
          expiry_date: '2027-03-01',
          status: 'ACTIVE',
        }];
      }
      return [];
    });

    render(<ModalProvider><WarrantyWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /Repair Warranties/i }));
    await screen.findByText(/REP-000099/, {}, { timeout: 2000 });
    expect(screen.getByText(/RW-INV-1/)).toBeInTheDocument();
    expect(screen.getByText('077 029 0008')).toBeInTheDocument();
    expect(screen.getByText('90 DAYS')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Claim' })).toBeEnabled();
  });
});
