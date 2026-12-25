import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WarrantyWorkspace } from '../warranty/WarrantyWorkspace';
import { DayEnd } from '../finance/DayEnd';
import { QuickRepairModal } from './QuickRepairModal';
import { ItemUnitsDrawer } from '../items/ItemUnitsDrawer';
import { ModalProvider } from '../../ui/modals';

const apiMock = vi.fn();

vi.mock('../../api/client', () => ({
  api: (...args: any[]) => apiMock(...args),
  apiBlob: vi.fn(),
}));

describe('Chunk 16o UI features', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('Fix 3: WarrantyWorkspace removes NONE option and labels active CHECKING ONLY as Checking only', async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/warranty/list')) {
        return Promise.resolve([
          {
            warranty_id: 'w1',
            warranty_no: 'WAR-001',
            warranty_type: 'CHECKING ONLY',
            start_date: '2026-12-20',
            expiry_date: '2026-12-27',
            status: 'ACTIVE',
            item_id: 'i1',
          },
          {
            warranty_id: 'w2',
            warranty_no: 'WAR-002',
            warranty_type: 'NONE',
            start_date: '2026-12-20',
            expiry_date: null,
            status: 'NONE',
            item_id: 'i2',
          },
        ]);
      }
      return Promise.resolve([]);
    });

    render(
      <ModalProvider>
        <WarrantyWorkspace isAdmin={true} onError={() => {}} />
      </ModalProvider>,
    );

    await waitFor(() => expect(screen.getByText('WAR-001')).toBeInTheDocument());
    expect(screen.queryByText('WAR-002')).not.toBeInTheDocument();
    const filterSelect = screen.getByLabelText('Filter warranty status');
    expect(filterSelect).not.toHaveTextContent('No warranty');
    expect(screen.getAllByText('Checking only').length).toBeGreaterThan(0);
  });

  it('Fix 7: DayEnd reason is optional; admin can close without counting, cashier cannot', async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === '/day/status') {
        return Promise.resolve({
          day_session_id: 'ds1',
          business_date: '2026-12-25',
          status: 'OPEN',
          opening_cash: 1000,
          expected_cash: 1500,
          version: 1,
        });
      }
      if (path === '/backup/status') return Promise.resolve({ status: 'OK' });
      return Promise.resolve({});
    });

    const { rerender } = render(
      <ModalProvider>
        <DayEnd isAdmin={true} onError={() => {}} />
      </ModalProvider>,
    );

    await waitFor(() => expect(screen.getByText('Complete Day End')).toBeInTheDocument());
    expect(screen.getByText(/Day End Reason \(optional\)/i)).toBeInTheDocument();
    expect(screen.getByText('Complete Day End')).not.toBeDisabled();

    rerender(
      <ModalProvider>
        <DayEnd isAdmin={false} onError={() => {}} />
      </ModalProvider>,
    );
    await waitFor(() => expect(screen.getByText('Complete Day End')).toBeDisabled());
    expect(screen.getByText('Cashier Shift End')).toBeDisabled();
  });

  it('Fix 8: QuickRepairModal submits quick repair payload', async () => {
    apiMock.mockImplementation((path: string, opts?: any) => {
      if (path.startsWith('/repairs/services') && !opts?.method) {
        return Promise.resolve([
          { service_id: 's1', name: 'Software Flash', service_type: 'SOFTWARE', default_amount: 1500 },
        ]);
      }
      if (path === '/repairs/quick') {
        return Promise.resolve({ repair_id: 'r1', repair_no: 'REP-900', status: 'DELIVERED' });
      }
      return Promise.resolve({});
    });

    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <ModalProvider>
        <QuickRepairModal onClose={onClose} onSaved={onSaved} onError={() => {}} />
      </ModalProvider>,
    );

    fireEvent.change(screen.getByLabelText('Repair or service'), { target: { value: 'Software Flash' } });
    fireEvent.change(screen.getByLabelText('Quick repair amount'), { target: { value: '1500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Quick Repair' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const call = apiMock.mock.calls.find(([p]) => p === '/repairs/quick');
    expect(call).toBeTruthy();
    const body = JSON.parse(call![1].body);
    expect(body.service_name).toBe('Software Flash');
    expect(body.amount).toBe('1500.00');
  });

  it('Fix 6: ItemUnitsDrawer hides buy cost for cashier and shows it for admin', async () => {
    apiMock.mockResolvedValue({
      item_id: 'i1',
      item_code: 'PHN01',
      description: 'iPhone 13',
      tracking_method: 'IMEI',
      total: 1,
      status_counts: { IN_STOCK: 1 },
      units: [
        {
          unit_id: 'u1',
          serialized_unit_id: 'u1',
          serial_number: '359900001234567',
          status: 'IN_STOCK',
          item_id: 'i1',
          item_code: 'PHN01',
          description: 'iPhone 13',
          purchase_date: '2026-12-01',
          buy_cost: 80000,
        },
      ],
    });

    const { rerender } = render(
      <ModalProvider>
        <ItemUnitsDrawer itemId="i1" itemCode="PHN01" description="iPhone 13" isAdmin={true} onClose={() => {}} onError={() => {}} />
      </ModalProvider>,
    );
    await waitFor(() => expect(screen.getByText('359900001234567')).toBeInTheDocument());
    expect(screen.getByText('Buy Cost')).toBeInTheDocument();

    rerender(
      <ModalProvider>
        <ItemUnitsDrawer itemId="i1" itemCode="PHN01" description="iPhone 13" isAdmin={false} onClose={() => {}} onError={() => {}} />
      </ModalProvider>,
    );
    await waitFor(() => expect(screen.queryByText('Buy Cost')).not.toBeInTheDocument());
  });
});
