import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ModalProvider } from '../../ui/modals';
import { WarrantyWorkspace } from './WarrantyWorkspace';

const apiMock = vi.mocked(api);

const cards = [
  {
    warranty_id: 'w1',
    warranty_no: 'WAR-000001',
    item_id: 'i1',
    item_code: 'PHN-01',
    description: 'Samsung Galaxy A15',
    brand: 'Samsung',
    model: 'Galaxy A15',
    serial_number: 'IMEI-111111',
    customer_name: 'Asha Perera',
    contact_no: '0771234567',
    warranty_type: 'MONTHS',
    duration_value: 12,
    start_date: '2026-01-10',
    expiry_date: '2027-01-10',
    status: 'ACTIVE',
    claim_id: null,
    claim_no: null,
  },
  {
    warranty_id: 'w2',
    warranty_no: 'WAR-000002',
    item_id: 'i2',
    item_code: 'BAT-02',
    description: 'Laptop battery',
    brand: 'Dell',
    model: 'Inspiron',
    serial_number: 'SN-222222',
    customer_name: 'Nimal Silva',
    contact_no: '0719999999',
    warranty_type: 'DAYS',
    duration_value: 30,
    start_date: '2025-01-01',
    expiry_date: '2025-01-31',
    status: 'EXPIRED',
    claim_id: null,
    claim_no: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(((path: string) => {
    if (path === '/warranty/list') return Promise.resolve(cards);
    if (path === '/warranty/claims') return Promise.resolve([]);
    return Promise.resolve({});
  }) as typeof api);
});

afterEach(() => cleanup());

function renderWorkspace() {
  return render(
    <ModalProvider>
      <WarrantyWorkspace isAdmin={false} onError={vi.fn()} />
    </ModalProvider>,
  );
}

describe('Warranty workspace cards', () => {
  it('renders customer, phone, device, serial, type, expiry and status on each card', async () => {
    renderWorkspace();
    await waitFor(() => expect(screen.getByText('Asha Perera')).toBeInTheDocument());

    const activeCard = screen.getByText('WAR-000001').closest('article') as HTMLElement;
    expect(within(activeCard).getByText('077 123 4567')).toBeInTheDocument();
    expect(within(activeCard).getByText('Samsung Galaxy A15')).toBeInTheDocument();
    expect(within(activeCard).getByText('IMEI-111111')).toBeInTheDocument();
    expect(within(activeCard).getByText('MONTHS · 12')).toBeInTheDocument();
    expect(within(activeCard).getByText('Active')).toBeInTheDocument();

    const expiredCard = screen.getByText('WAR-000002').closest('article') as HTMLElement;
    expect(within(expiredCard).getByText('Expired')).toBeInTheDocument();
  });

  it('searches by phone and filters by status', async () => {
    renderWorkspace();
    await waitFor(() => expect(screen.getByText('Asha Perera')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Search warranties'), { target: { value: '0719' } });
    expect(screen.getByText('Nimal Silva')).toBeInTheDocument();
    expect(screen.queryByText('Asha Perera')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search warranties'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter warranty status'), { target: { value: 'EXPIRED' } });
    expect(screen.getByText('Nimal Silva')).toBeInTheDocument();
    expect(screen.queryByText('Asha Perera')).not.toBeInTheDocument();
  });

  it('opens the details modal and the create-claim modal from a card', async () => {
    renderWorkspace();
    await waitFor(() => expect(screen.getByText('Asha Perera')).toBeInTheDocument());

    const activeCard = screen.getByText('WAR-000001').closest('article') as HTMLElement;
    fireEvent.click(within(activeCard).getByText('View Details'));
    const dialog = screen.getByRole('dialog', { name: 'Warranty WAR-000001' });
    expect(within(dialog).getByText('IMEI-111111')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Close warranty details'));
    fireEvent.click(within(activeCard).getByText('Create Claim'));
    expect(screen.getByRole('dialog', { name: 'Create claim for WAR-000001' })).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity')).toBeInTheDocument();
  });

  it('switches segmented tabs and opens the manual claim modal', async () => {
    apiMock.mockImplementation(((path: string) => {
      if (path === '/warranty/list') return Promise.resolve(cards);
      if (path === '/warranty/claims') {
        return Promise.resolve([
          {
            claim_id: 'c1',
            claim_no: 'CLM-0001',
            version: 2,
            item_id: 'i1',
            product_warranty_id: 'w1',
            quantity: '1',
            admin_decision: 'PENDING_ADMIN',
            replacement_outcome: null,
            notes: 'Screen flicker',
          },
        ]);
      }
      return Promise.resolve({});
    }) as typeof api);

    renderWorkspace();
    await waitFor(() => expect(screen.getByText('Asha Perera')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /Claims History/i }));
    expect(await screen.findByText('CLM-0001')).toBeInTheDocument();
    expect(screen.getByText('Pending Admin')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Create a claim without a warranty card/i }));
    expect(screen.getByRole('dialog', { name: 'Create a claim without a warranty card' })).toBeInTheDocument();
  });
});
