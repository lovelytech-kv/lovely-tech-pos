import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ModalProvider } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { getNavForRole } from '../../config/navigation';
import { useMyPermissions } from '../../hooks/useMyPermissions';
import { BrandsPanel } from './BrandsPanel';
import { DashboardPanel } from './DashboardPanel';
import { ReloadCustomerSalesPanel } from './ReloadCustomerSalesPanel';
import { ReloadHistoryPanel } from './ReloadHistoryPanel';
import { ReloadSimWorkspace } from './ReloadSimWorkspace';
import { ReloadTopupsPanel } from './ReloadTopupsPanel';
import { SimBuysPanel } from './SimBuysPanel';
import { SimHistoryPanel } from './SimHistoryPanel';
import { SimSalesPanel } from './SimSalesPanel';
import { reloadSimAccess } from './reloadSimShared';
import { UserPermissionsModal } from '../users/UserPermissionsModal';
import { RolePermissionsManager } from '../users/RolePermissionsManager';

const apiMock = vi.mocked(api);

const BRANDS = [
  { id: 'b1', name: 'Dialog', is_active: true, reload_profit_percent: '5.00' },
  { id: 'b2', name: 'Mobitel', is_active: true, reload_profit_percent: null },
  { id: 'b3', name: 'Hutch', is_active: false, reload_profit_percent: null },
];

function renderPanel(ui: React.ReactElement) {
  return render(<ModalProvider>{ui}</ModalProvider>);
}

function jsonBody(init?: RequestInit): any {
  return init?.body ? JSON.parse(String(init.body)) : null;
}

function methodOf(init?: RequestInit): string {
  return init?.method ?? 'GET';
}

async function waitForBrandOptionsIn(container: HTMLElement) {
  await waitFor(() => {
    const select = within(container).getByLabelText('Brand') as HTMLSelectElement;
    expect(Array.from(select.options).some((option) => option.value === 'b1')).toBe(true);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockReset();
});

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Part A — tab visibility and workspace sub-navigation (Chunk 13b-8 Option A)
// ---------------------------------------------------------------------------
describe('Chunk 7b Part A — Reload & SIM tab and workspace', () => {
  it('shows the tab for a cashier with RELOAD_SIM_VIEW and hides it without the permission', () => {
    const withView = getNavForRole('CASHIER', ['RELOAD_SIM_VIEW', 'cash.view', 'reports.view']);
    const primaryKeys = withView.filter((item) => item.group === 'primary').map((item) => item.key);
    expect(primaryKeys).toContain('ReloadSim');
    expect(primaryKeys.indexOf('ReloadSim')).toBe(primaryKeys.indexOf('Cash/Day') + 1);
    expect(primaryKeys.indexOf('Reports')).toBe(primaryKeys.indexOf('ReloadSim') + 1);
    expect(withView.find((item) => item.key === 'ReloadSim')?.label).toBe('Reload & SIM');

    const withoutView = getNavForRole('CASHIER', ['SALE_CREATE']);
    expect(withoutView.some((item) => item.key === 'ReloadSim')).toBe(false);

    const admin = getNavForRole('ADMIN', []);
    expect(admin.some((item) => item.key === 'ReloadSim')).toBe(true);
  });

  it('maps effective server permissions to Reload & SIM surfaces', () => {
    expect(reloadSimAccess('CASHIER', ['RELOAD_SIM_VIEW'])).toEqual({
      canView: true,
      canEdit: false,
      canManageBrands: false,
    });
    expect(
      reloadSimAccess('CASHIER', ['RELOAD_SIM_VIEW', 'RELOAD_SIM_EDIT']).canEdit,
    ).toBe(true);
    expect(
      reloadSimAccess('CASHIER', ['RELOAD_SIM_VIEW', 'RELOAD_SIM_BRAND_MANAGE'])
        .canManageBrands,
    ).toBe(true);
    expect(reloadSimAccess('CASHIER', ['SALE_CREATE']).canView).toBe(false);
    expect(reloadSimAccess('ADMIN', [])).toEqual({
      canView: true,
      canEdit: true,
      canManageBrands: true,
    });
  });

  it('defaults to Dashboard and switches sub-sections (Option A)', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      if (path.startsWith('/reload-sim/topups')) return [];
      if (path.startsWith('/reload-sim/customer-sales')) return [];
      if (path.startsWith('/reload-sim/sim-buys')) return [];
      if (path.startsWith('/reload-sim/sim-sales')) return [];
      return [];
    });

    renderPanel(
      <ReloadSimWorkspace
        isAdmin={false}
        canEdit
        canManageBrands
        onError={vi.fn()}
      />,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Dashboard',
      'Reload History',
      'SIM History',
      'Brands',
    ]);
    expect(screen.getByRole('tab', { name: 'Dashboard' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Total Top-ups')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Topup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter Customer Sales' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add SIM Buy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add SIM Sale' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Reload History' }));
    expect(await screen.findByRole('heading', { name: 'Reload Top-ups' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reload Customer Sales' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Topup' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'SIM History' }));
    expect(await screen.findByRole('heading', { name: 'SIM Buys' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'SIM Sales' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add SIM Buy' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Brands' }));
    expect(await screen.findByRole('heading', { name: /Reload & SIM Brands/ })).toBeInTheDocument();
  });

  it('hides the Brands sub-section for a cashier without RELOAD_SIM_BRAND_MANAGE', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    renderPanel(
      <ReloadSimWorkspace
        isAdmin={false}
        canEdit={false}
        canManageBrands={false}
        onError={vi.fn()}
      />,
    );
    expect(screen.queryByRole('tab', { name: 'Brands' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Reload History' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'SIM History' })).toBeInTheDocument();
    expect(await screen.findByText('Total Top-ups')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Part B — Brands management
// ---------------------------------------------------------------------------
describe('Chunk 7b Part B — Brands panel', () => {
  it('loads brands with search and creates a brand with profit %', async () => {
    let brands = [{ id: 'b1', name: 'Dialog', is_active: true, reload_profit_percent: '5.00' }];
    const posts: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands?') && method === 'GET') {
        const url = new URL(path, 'http://localhost');
        const q = (url.searchParams.get('q') || '').toLowerCase();
        return brands.filter((row) => row.name.toLowerCase().includes(q));
      }
      if (path === '/reload-sim/brands' && method === 'POST') {
        const body = jsonBody(init);
        posts.push(body);
        const created = {
          id: 'b-new',
          name: body.name,
          is_active: true,
          reload_profit_percent: body.reload_profit_percent,
        };
        brands = [...brands, created];
        return created;
      }
      return [];
    });

    renderPanel(<BrandsPanel canManage />);
    expect(await screen.findByText('Dialog')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search brands'), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.queryByText('Dialog')).not.toBeInTheDocument());
    const paths = apiMock.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.includes('q=zzz') && path.includes('include_inactive=true'))).toBe(true);

    fireEvent.change(screen.getByLabelText('Search brands'), { target: { value: '' } });
    expect(await screen.findByText('Dialog')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Brand name'), { target: { value: 'Mobitel' } });
    fireEvent.change(screen.getByLabelText('Reload profit % (optional)'), { target: { value: '4.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Brand' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ name: 'Mobitel', reload_profit_percent: '4.5' });
    expect(await screen.findByText('Mobitel')).toBeInTheDocument();
  });

  it('handles duplicate brand 409 with a clear error', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/reload-sim/brands?') && methodOf(init) === 'GET') {
        return [{ id: 'b1', name: 'Dialog', is_active: true, reload_profit_percent: null }];
      }
      if (path === '/reload-sim/brands' && methodOf(init) === 'POST') {
        throw new Error('Brand already exists');
      }
      return [];
    });
    renderPanel(<BrandsPanel canManage />);
    await screen.findByText('Dialog');
    fireEvent.change(screen.getByLabelText('Brand name'), { target: { value: 'dialog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Brand' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Brand already exists');
  });

  it('edits a brand with name, profit % and active toggle', async () => {
    let brands = [
      { id: 'b1', name: 'Dialog', is_active: true, reload_profit_percent: '5.00' },
    ];
    const puts: Array<{ path: string; body: any }> = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands?') && method === 'GET') return brands;
      if (path === '/reload-sim/brands/b1' && method === 'PUT') {
        const body = jsonBody(init);
        puts.push({ path, body });
        brands = [{ ...brands[0], ...body }];
        return brands[0];
      }
      return [];
    });
    renderPanel(<BrandsPanel canManage />);
    const row = (await screen.findByText('Dialog')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit brand' });
    fireEvent.change(within(dialog).getByLabelText('Edit brand name'), { target: { value: 'Dialog GSM' } });
    fireEvent.change(within(dialog).getByLabelText('Edit reload profit %'), { target: { value: '6.25' } });
    fireEvent.click(within(dialog).getByLabelText('Active'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({
      name: 'Dialog GSM',
      is_active: false,
      reload_profit_percent: '6.25',
    });
    expect(await screen.findByText('Dialog GSM')).toBeInTheDocument();
  });

  it('shows the in-use toast when delete returns 409 and deletes an unused brand', async () => {
    let brands = [
      { id: 'b1', name: 'Dialog', is_active: true, reload_profit_percent: null },
      { id: 'b2', name: 'Unused', is_active: true, reload_profit_percent: null },
    ];
    const deletes: string[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands?') && method === 'GET') return brands;
      if (method === 'DELETE') {
        deletes.push(path);
        if (path.endsWith('/b1')) {
          throw new Error(
            'Cannot delete brand: it is referenced by reload/SIM entries. Deactivate it instead.',
          );
        }
        brands = brands.filter((row) => !path.endsWith(`/${row.id}`));
        return { id: 'b2', deleted: true };
      }
      return [];
    });

    const messages: string[] = [];
    const unsubscribe = toast.subscribe((message) => messages.push(message));
    try {
      renderPanel(<BrandsPanel canManage />);
      const dialogRow = (await screen.findByText('Dialog')).closest('tr') as HTMLElement;
      fireEvent.click(within(dialogRow).getByRole('button', { name: 'Delete' }));
      const confirmDialog = await screen.findByRole('dialog', { name: 'Delete brand?' });
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete brand' }));
      await waitFor(() =>
        expect(messages).toContain('Brand is in use — deactivate instead'),
      );
      expect(screen.getByText('Brand is in use — deactivate instead')).toBeInTheDocument();

      const unusedRow = (await screen.findByText('Unused')).closest('tr') as HTMLElement;
      fireEvent.click(within(unusedRow).getByRole('button', { name: 'Delete' }));
      const secondConfirm = await screen.findByRole('dialog', { name: 'Delete brand?' });
      fireEvent.click(within(secondConfirm).getByRole('button', { name: 'Delete brand' }));
      await waitFor(() =>
        expect(screen.queryByText('Unused')).not.toBeInTheDocument(),
      );
      expect(deletes.some((path) => path.endsWith('/b2'))).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('does not render for a user without RELOAD_SIM_BRAND_MANAGE', () => {
    renderPanel(<BrandsPanel canManage={false} />);
    expect(screen.queryByText('Reload & SIM Brands')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Search brands')).not.toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Part C — Reload top-ups (history list + dashboard quick action modal)
// ---------------------------------------------------------------------------
describe('Chunk 7b Part C — Reload top-ups panel & modal', () => {
  const topupRow = {
    id: 't1',
    brand_id: 'b1',
    brand_name: 'Dialog',
    amount: '150.00',
    source: 'DRAWER',
    business_date: '2026-01-15',
    notes: 'float',
    created_by: 'user-1',
    version: 4,
  };

  it('loads and filters the top-up list with no inline add form', async () => {
    const listCalls: string[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/reload-sim/brands') && methodOf(init) === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/topups') && methodOf(init) === 'GET') {
        listCalls.push(path);
        return [topupRow];
      }
      return [];
    });
    renderPanel(<ReloadTopupsPanel canEdit={false} />);
    expect(await screen.findByText('float')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 150.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'Add Top-up' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-01-31' } });
    fireEvent.change(screen.getByLabelText('Filter by brand'), { target: { value: 'b2' } });
    await waitFor(() =>
      expect(
        listCalls.some(
          (path) =>
            path.includes('date_from=2026-01-01') &&
            path.includes('date_to=2026-01-31') &&
            path.includes('brand_id=b2'),
        ),
      ).toBe(true),
    );
  });

  it('allows a cashier to create top-ups via Dashboard quick action modal and refreshes dashboard', async () => {
    const posts: any[] = [];
    let dashboardCalls = 0;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) {
        dashboardCalls += 1;
        return { reload: {}, sim: {} };
      }
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/topups' && method === 'POST') {
        const body = jsonBody(init);
        posts.push(body);
        return { id: `new-${posts.length}`, ...body, brand_name: 'Dialog', version: 1 };
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');
    const initialCalls = dashboardCalls;

    fireEvent.click(screen.getByRole('button', { name: 'Add Topup' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add Topup' });
    await waitForBrandOptionsIn(dialog);
    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Amount (Rs.)'), { target: { value: '100' } });
    fireEvent.change(within(dialog).getByLabelText('Source'), { target: { value: 'DRAWER' } });
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'drawer float' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Topup' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      brand_id: 'b1',
      amount: '100',
      source: 'DRAWER',
      notes: 'drawer float',
    });
    expect(posts[0].business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await waitFor(() => expect(dashboardCalls).toBeGreaterThan(initialCalls));
    expect(screen.queryByRole('dialog', { name: 'Add Topup' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add Topup' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Add Topup' });
    await waitForBrandOptionsIn(dialog2);
    fireEvent.change(within(dialog2).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog2).getByLabelText('Source'), { target: { value: 'OWNER' } });
    fireEvent.change(within(dialog2).getByLabelText('Amount (Rs.)'), { target: { value: '250' } });
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Save Topup' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ amount: '250', source: 'OWNER', notes: null });
  });

  it('lets an admin edit with a hidden version field via PUT', async () => {
    const puts: Array<{ path: string; body: any }> = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/topups') && method === 'GET') return [topupRow];
      if (path.startsWith('/reload-sim/topups/t1') && method === 'PUT') {
        const body = jsonBody(init);
        puts.push({ path, body });
        return { ...topupRow, ...body, version: 5 };
      }
      return [];
    });
    renderPanel(<ReloadTopupsPanel canEdit />);
    const row = (await screen.findByText('float')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit reload top-up' });
    expect(dialog.querySelector('input[name="version"]')).toHaveValue('4');
    fireEvent.change(within(dialog).getByLabelText('Edit amount (Rs.)'), { target: { value: '275' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].path).toBe('/reload-sim/topups/t1');
    expect(puts[0].body).toMatchObject({ amount: '275', version: 4 });
  });

  it('shows a clear error and Reload data action on version conflict', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/topups') && method === 'GET') return [topupRow];
      if (path.startsWith('/reload-sim/topups/t1') && method === 'PUT') {
        throw new Error('Entry changed; reload before editing');
      }
      return [];
    });
    renderPanel(<ReloadTopupsPanel canEdit />);
    const row = (await screen.findByText('float')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit reload top-up' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await within(dialog).findByText('This entry changed elsewhere. Reload the data and try again.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Reload data' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Part D — Reload customer sales
// ---------------------------------------------------------------------------
describe('Chunk 7b Part D — Reload customer sales panel & modal', () => {
  const saleRow = {
    id: 's1',
    brand_id: 'b1',
    brand_name: 'Dialog',
    payment_method: 'CASH',
    amount: '200.00',
    business_date: '2026-01-15',
    notes: 'day end',
    created_by: 'user-1',
    version: 2,
  };

  it('creates CASH and ONLINE totals via Dashboard modal and sends the selected payment method', async () => {
    const posts: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/customer-sales' && method === 'POST') {
        const body = jsonBody(init);
        posts.push(body);
        return { id: `new-${posts.length}`, ...body, brand_name: 'Dialog', version: 1 };
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');

    fireEvent.click(screen.getByRole('button', { name: 'Enter Customer Sales' }));
    const dialog = await screen.findByRole('dialog', { name: 'Enter Customer Sales' });
    await waitForBrandOptionsIn(dialog);
    expect(
      within(dialog).getByText(
        'Enter the total reload amount sold to customers for this brand and payment method. POS cash drawer includes CASH totals only.',
      ),
    ).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Amount (Rs.)'), { target: { value: '200' } });
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'day end' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Customer Sale' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      brand_id: 'b1',
      payment_method: 'CASH',
      amount: '200',
      notes: 'day end',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Enter Customer Sales' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Enter Customer Sales' });
    await waitForBrandOptionsIn(dialog2);
    fireEvent.change(within(dialog2).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.click(within(dialog2).getByRole('radio', { name: 'ONLINE' }));
    fireEvent.change(within(dialog2).getByLabelText('Amount (Rs.)'), { target: { value: '350' } });
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Save Customer Sale' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ payment_method: 'ONLINE', amount: '350' });
  });

  it('shows the duplicate-entry error on 409', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/customer-sales' && method === 'POST') {
        throw new Error('Entry already exists for this brand/payment/date, use edit');
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');
    fireEvent.click(screen.getByRole('button', { name: 'Enter Customer Sales' }));
    const dialog = await screen.findByRole('dialog', { name: 'Enter Customer Sales' });
    await waitForBrandOptionsIn(dialog);
    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Amount (Rs.)'), { target: { value: '200' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Customer Sale' }));
    expect(
      await within(dialog).findByText(
        'An entry already exists for this brand/payment/date — edit the existing entry instead',
      ),
    ).toBeInTheDocument();
  });

  it('shows per-brand per-payment totals and applies date range filters', async () => {
    const listCalls: string[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/customer-sales') && method === 'GET') {
        listCalls.push(path);
        return [
          { ...saleRow, id: 's1', payment_method: 'CASH', amount: '100.00' },
          { ...saleRow, id: 's2', payment_method: 'CASH', amount: '50.00' },
          { ...saleRow, id: 's3', payment_method: 'ONLINE', amount: '200.00' },
          {
            ...saleRow,
            id: 's4',
            brand_id: 'b2',
            brand_name: 'Mobitel',
            payment_method: 'CASH',
            amount: '30.00',
          },
        ];
      }
      return [];
    });
    renderPanel(<ReloadCustomerSalesPanel canEdit={false} />);
    expect(await screen.findByText('Dialog · CASH')).toBeInTheDocument();
    const totals = screen.getByLabelText('Totals by brand and payment');
    expect(within(totals).getByText('Rs. 150.00')).toBeInTheDocument();
    expect(within(totals).getByText('Dialog · ONLINE')).toBeInTheDocument();
    expect(within(totals).getByText('Rs. 200.00')).toBeInTheDocument();
    expect(within(totals).getByText('Mobitel · CASH')).toBeInTheDocument();
    expect(within(totals).getByText('Rs. 30.00')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-02-28' } });
    await waitFor(() =>
      expect(
        listCalls.some(
          (path) => path.includes('date_from=2026-02-01') && path.includes('date_to=2026-02-28'),
        ),
      ).toBe(true),
    );
  });

  it('hides Edit for cashier and lets admin edit with version', async () => {
    const puts: Array<{ path: string; body: any }> = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/customer-sales') && method === 'GET') return [saleRow];
      if (path.startsWith('/reload-sim/customer-sales/s1') && method === 'PUT') {
        const body = jsonBody(init);
        puts.push({ path, body });
        return { ...saleRow, ...body, version: 3 };
      }
      return [];
    });
    const view = renderPanel(<ReloadCustomerSalesPanel canEdit={false} />);
    await screen.findByText('day end');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    view.unmount();
    cleanup();

    renderPanel(<ReloadCustomerSalesPanel canEdit />);
    const row = (await screen.findByText('day end')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit reload customer sale' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Edit ONLINE' }));
    fireEvent.change(within(dialog).getByLabelText('Edit amount (Rs.)'), { target: { value: '225' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].path).toBe('/reload-sim/customer-sales/s1');
    expect(puts[0].body).toMatchObject({
      payment_method: 'ONLINE',
      amount: '225',
      version: 2,
    });
  });
});

// ---------------------------------------------------------------------------
// Part E — SIM buys
// ---------------------------------------------------------------------------
describe('Chunk 7b Part E — SIM buys panel & modal', () => {
  const buyRow = {
    id: 'sb1',
    brand_id: 'b1',
    brand_name: 'Dialog',
    unit_buy_price: '100.00',
    quantity: 2,
    total_cost: '200.00',
    drawer_effect: true,
    business_date: '2026-01-15',
    notes: 'stock',
    created_by: 'user-1',
    version: 5,
  };

  it('creates a SIM buy via Dashboard modal with preview total and drawer-effect payload', async () => {
    const posts: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/sim-buys' && method === 'POST') {
        const body = jsonBody(init);
        posts.push(body);
        return { id: `new-${posts.length}`, ...body, total_cost: '0.00', brand_name: 'Dialog', version: 1 };
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');

    fireEvent.click(screen.getByRole('button', { name: 'Add SIM Buy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add SIM Buy' });
    await waitForBrandOptionsIn(dialog);
    expect(within(dialog).getByText(/This amount will be subtracted from today's cash drawer expected balance/)).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Unit Buy Price (Rs.)'), { target: { value: '100' } });
    fireEvent.change(within(dialog).getByLabelText('Quantity'), { target: { value: '3' } });
    expect(within(dialog).getByText('Rs. 300.00')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save SIM Buy' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      brand_id: 'b1',
      unit_buy_price: '100',
      quantity: 3,
      drawer_effect: true,
      notes: null,
    });
    expect(posts[0].total_cost).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Add SIM Buy' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Add SIM Buy' });
    await waitForBrandOptionsIn(dialog2);
    fireEvent.click(within(dialog2).getByLabelText('Deduct from cash drawer'));
    expect(within(dialog2).queryByText(/This amount will be subtracted from today's cash drawer expected balance/)).not.toBeInTheDocument();
    fireEvent.change(within(dialog2).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog2).getByLabelText('Unit Buy Price (Rs.)'), { target: { value: '50' } });
    fireEvent.change(within(dialog2).getByLabelText('Quantity'), { target: { value: '2' } });
    expect(within(dialog2).getByText('Rs. 100.00')).toBeInTheDocument();
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Save SIM Buy' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ quantity: 2, drawer_effect: false });
  });

  it('shows the server 400 error when total validation fails', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/sim-buys' && method === 'POST') {
        throw new Error('total_cost must equal unit_buy_price x quantity');
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');
    fireEvent.click(screen.getByRole('button', { name: 'Add SIM Buy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add SIM Buy' });
    await waitForBrandOptionsIn(dialog);
    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Unit Buy Price (Rs.)'), { target: { value: '100' } });
    fireEvent.change(within(dialog).getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save SIM Buy' }));
    expect(
      await within(dialog).findByText('total_cost must equal unit_buy_price x quantity'),
    ).toBeInTheDocument();
  });

  it('hides Edit for cashier and lets admin edit with version', async () => {
    const puts: Array<{ path: string; body: any }> = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/sim-buys') && method === 'GET') return [buyRow];
      if (path.startsWith('/reload-sim/sim-buys/sb1') && method === 'PUT') {
        const body = jsonBody(init);
        puts.push({ path, body });
        return { ...buyRow, ...body, version: 6 };
      }
      return [];
    });
    const view = renderPanel(<SimBuysPanel canEdit={false} />);
    await screen.findByText('stock');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    view.unmount();
    cleanup();

    renderPanel(<SimBuysPanel canEdit />);
    const row = (await screen.findByText('stock')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit SIM buy' });
    fireEvent.change(within(dialog).getByLabelText('Edit unit buy price (Rs.)'), { target: { value: '120' } });
    fireEvent.change(within(dialog).getByLabelText('Edit quantity'), { target: { value: '3' } });
    expect(within(dialog).getByText('Rs. 360.00')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByLabelText('Deduct from cash drawer'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].path).toBe('/reload-sim/sim-buys/sb1');
    expect(puts[0].body).toMatchObject({
      unit_buy_price: '120',
      quantity: 3,
      drawer_effect: false,
      version: 5,
    });
  });
});

// ---------------------------------------------------------------------------
// Part F — SIM sales
// ---------------------------------------------------------------------------
describe('Chunk 7b Part F — SIM sales panel & modal', () => {
  const saleRow = {
    id: 'ss1',
    brand_id: 'b1',
    brand_name: 'Dialog',
    unit_sale_price: '150.00',
    quantity: 2,
    total_amount: '300.00',
    payment_method: 'CASH',
    business_date: '2026-01-15',
    notes: 'counter',
    created_by: 'user-1',
    version: 3,
  };

  it('creates CASH and ONLINE sales via Dashboard modal with preview total and drawer hints', async () => {
    const posts: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path === '/reload-sim/sim-sales' && method === 'POST') {
        const body = jsonBody(init);
        posts.push(body);
        return { id: `new-${posts.length}`, ...body, total_amount: '0.00', brand_name: 'Dialog', version: 1 };
      }
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    await screen.findByText('Total Top-ups');

    fireEvent.click(screen.getByRole('button', { name: 'Add SIM Sale' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add SIM Sale' });
    await waitForBrandOptionsIn(dialog);
    fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog).getByLabelText('Unit Sale Price (Rs.)'), { target: { value: '150' } });
    fireEvent.change(within(dialog).getByLabelText('Quantity'), { target: { value: '2' } });
    expect(within(dialog).getByText('Rs. 300.00')).toBeInTheDocument();
    expect(within(dialog).getByText(/included in cash drawer expected balance/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save SIM Sale' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      brand_id: 'b1',
      unit_sale_price: '150',
      quantity: 2,
      payment_method: 'CASH',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Add SIM Sale' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Add SIM Sale' });
    await waitForBrandOptionsIn(dialog2);
    fireEvent.click(within(dialog2).getByRole('radio', { name: 'ONLINE' }));
    expect(within(dialog2).getByText(/not included in cash drawer/)).toBeInTheDocument();
    fireEvent.change(within(dialog2).getByLabelText('Brand'), { target: { value: 'b1' } });
    fireEvent.change(within(dialog2).getByLabelText('Unit Sale Price (Rs.)'), { target: { value: '80' } });
    fireEvent.change(within(dialog2).getByLabelText('Quantity'), { target: { value: '4' } });
    expect(within(dialog2).getByText('Rs. 320.00')).toBeInTheDocument();
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Save SIM Sale' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({
      unit_sale_price: '80',
      quantity: 4,
      payment_method: 'ONLINE',
    });
  });

  it('hides Edit for cashier and lets admin edit with version', async () => {
    const puts: Array<{ path: string; body: any }> = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = methodOf(init);
      if (path.startsWith('/reload-sim/brands') && method === 'GET') return BRANDS;
      if (path.startsWith('/reload-sim/sim-sales') && method === 'GET') return [saleRow];
      if (path.startsWith('/reload-sim/sim-sales/ss1') && method === 'PUT') {
        const body = jsonBody(init);
        puts.push({ path, body });
        return { ...saleRow, ...body, version: 4 };
      }
      return [];
    });
    const view = renderPanel(<SimSalesPanel canEdit={false} />);
    await screen.findByText('counter');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    view.unmount();
    cleanup();

    renderPanel(<SimSalesPanel canEdit />);
    const row = (await screen.findByText('counter')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit SIM sale' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Edit ONLINE' }));
    fireEvent.change(within(dialog).getByLabelText('Edit unit sale price (Rs.)'), { target: { value: '175' } });
    fireEvent.change(within(dialog).getByLabelText('Edit quantity'), { target: { value: '2' } });
    expect(within(dialog).getByText('Rs. 350.00')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].path).toBe('/reload-sim/sim-sales/ss1');
    expect(puts[0].body).toMatchObject({
      unit_sale_price: '175',
      quantity: 2,
      payment_method: 'ONLINE',
      version: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// Part G — Dashboard
// ---------------------------------------------------------------------------
describe('Chunk 7b Part G — Reload & SIM dashboard', () => {
  const dashboardData = {
    reload: {
      total_topups_amount: '1000.00',
      total_topups_drawer_amount: '700.00',
      total_topups_owner_amount: '300.00',
      total_customer_sales_amount: '600.00',
      total_customer_cash_amount: '400.00',
      total_customer_online_amount: '200.00',
      per_brand: [
        {
          brand_id: 'b1',
          brand_name: 'Dialog',
          topups_amount: '1000.00',
          customer_sales_amount: '600.00',
          running_balance: '400.00',
          profit: '30.00',
        },
      ],
    },
    sim: {
      total_buy_amount: '500.00',
      total_sale_amount: '750.00',
      total_stock_units: 5,
      profit: '250.00',
      per_brand: [
        {
          brand_id: 'b1',
          brand_name: 'Dialog',
          buy_qty: 10,
          sale_qty: 5,
          stock_qty: 5,
          buy_amount: '500.00',
          sale_amount: '750.00',
          profit: '250.00',
        },
      ],
    },
  };

  it('hides profit fields from a cashier but shows wallet balances', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) return dashboardData;
      if (path.startsWith('/reload-sim/wallet-balance')) {
        return [{ brand_id: 'b1', brand_name: 'Dialog', wallet_running_balance: '450.00' }];
      }
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    expect(await screen.findByText('Total Top-ups')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 1000.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Rs. 700.00')).toBeInTheDocument();
    expect(screen.getByText('Rs. 300.00')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 600.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Profit')).not.toBeInTheDocument();
    expect(screen.queryByText('SIM Profit')).not.toBeInTheDocument();
    expect(screen.queryByText('Rs. 30.00')).not.toBeInTheDocument();
    expect(screen.queryByText('Rs. 250.00')).not.toBeInTheDocument();

    expect(screen.getByText('Wallet Balance by Brand')).toBeInTheDocument();
    expect(screen.getByText('Rs. 450.00')).toBeInTheDocument();
  });

  it('shows profit totals and columns to an admin', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) return dashboardData;
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit />);
    expect(await screen.findByText('Total Top-ups')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader', { name: 'Profit' })).toHaveLength(2);
    expect(screen.getByText('SIM Profit')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 250.00')).toHaveLength(2);
    expect(screen.getByText('Rs. 30.00')).toBeInTheDocument();
  });

  it('updates numbers with date range and renders empty state cleanly', async () => {
    let total = '100.00';
    const calls: string[] = [];
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) {
        calls.push(path);
        if (path.includes('date_from=2026-02-01')) total = '777.00';
        return {
          reload: {
            total_topups_amount: total,
            total_topups_drawer_amount: '0.00',
            total_topups_owner_amount: '0.00',
            total_customer_sales_amount: '0.00',
            total_customer_cash_amount: '0.00',
            total_customer_online_amount: '0.00',
            per_brand: [],
          },
          sim: {
            total_buy_amount: '0.00',
            total_sale_amount: '0.00',
            total_stock_units: 0,
            per_brand: [],
          },
        };
      }
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    const view = renderPanel(<DashboardPanel canViewProfit={false} />);
    expect(await screen.findByText('Rs. 100.00')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-02-01' } });
    expect(await screen.findByText('Rs. 777.00')).toBeInTheDocument();
    expect(calls.some((path) => path.includes('date_from=2026-02-01'))).toBe(true);
    view.unmount();
    cleanup();

    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) {
        return {
          reload: {
            total_topups_amount: '0.00',
            total_topups_drawer_amount: '0.00',
            total_topups_owner_amount: '0.00',
            total_customer_sales_amount: '0.00',
            total_customer_cash_amount: '0.00',
            total_customer_online_amount: '0.00',
            per_brand: [],
          },
          sim: {
            total_buy_amount: '0.00',
            total_sale_amount: '0.00',
            total_stock_units: 0,
            per_brand: [],
          },
        };
      }
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} />);
    expect(await screen.findByText('No reload activity for this range.')).toBeInTheDocument();
    expect(screen.getByText('No SIM activity for this range.')).toBeInTheDocument();
    expect(screen.getByText('No wallet balances.')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 0.00').length).toBeGreaterThanOrEqual(8);
  });

  it('hides quick action buttons when canAdd is false', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/dashboard')) return { reload: {}, sim: {} };
      if (path.startsWith('/reload-sim/wallet-balance')) return [];
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      return [];
    });
    renderPanel(<DashboardPanel canViewProfit={false} canAdd={false} />);
    await screen.findByText('Total Top-ups');
    expect(screen.queryByRole('button', { name: 'Add Topup' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enter Customer Sales' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add SIM Buy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add SIM Sale' })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Part H — Server permission lists in Users/Roles screens
// ---------------------------------------------------------------------------
describe('Chunk 7b Part H — Reload & SIM permissions in Users screen', () => {
  const permissionRows = [
    { code: 'SALE_CREATE', name: 'Create Sale', description: 'Create sales' },
    {
      code: 'RELOAD_SIM_VIEW',
      name: 'Reload & SIM View',
      description: 'View the Reload & SIM tab and add entries',
    },
    {
      code: 'RELOAD_SIM_EDIT',
      name: 'Reload & SIM Edit',
      description: 'Edit Reload & SIM entries and view profit',
    },
    {
      code: 'RELOAD_SIM_BRAND_MANAGE',
      name: 'Manage Reload & SIM Brands',
      description: 'Create, edit and delete Reload & SIM brands',
    },
  ];
  const roleRows = [
    {
      role_id: 'role-cashier',
      code: 'CASHIER',
      name: 'Cashier',
      permissions: ['SALE_CREATE', 'RELOAD_SIM_VIEW'],
    },
  ];

  it('shows the three Reload & SIM permissions in the user permissions modal', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/admin/permissions') return permissionRows;
      if (path === '/admin/roles') return roleRows;
      return [];
    });
    renderPanel(
      <UserPermissionsModal
        user={{
          user_id: 'u1',
          username: 'cashier1',
          display_name: 'Cashier One',
          role: 'CASHIER',
          role_id: 'role-cashier',
          branch_id: 'br1',
          is_active: true,
          must_change_password: false,
          discount_limit_percent: 0,
          version: 1,
          created_at: null,
          last_login_at: null,
          failed_login_count: 0,
          locked_until: null,
          override_permissions: null,
        }}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );
    expect(await screen.findByText('Reload & SIM View')).toBeInTheDocument();
    expect(screen.getByText('Reload & SIM Edit')).toBeInTheDocument();
    expect(screen.getByText('Manage Reload & SIM Brands')).toBeInTheDocument();
  });

  it('shows the Reload & SIM permissions in the role permissions manager', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/admin/permissions') return permissionRows;
      if (path === '/admin/roles') return roleRows;
      return [];
    });
    renderPanel(<RolePermissionsManager onClose={vi.fn()} />);
    expect(await screen.findByText('Reload & SIM View')).toBeInTheDocument();
    expect(screen.getByText('Reload & SIM Edit')).toBeInTheDocument();
    expect(screen.getByText('Manage Reload & SIM Brands')).toBeInTheDocument();
  });

  it('loads effective permission codes for the signed-in user from /permissions/mine', async () => {
    apiMock.mockResolvedValue([
      { code: 'RELOAD_SIM_VIEW' },
      { code: 'RELOAD_SIM_EDIT' },
    ] as any);
    const { result } = renderHook(() => useMyPermissions());
    await waitFor(() =>
      expect(result.current).toEqual(['RELOAD_SIM_VIEW', 'RELOAD_SIM_EDIT']),
    );
    expect(apiMock).toHaveBeenCalledWith('/permissions/mine');
  });
});

// ---------------------------------------------------------------------------
// Chunk 13b-8 — History tabs: search, type filter, pagination, no inline forms
// ---------------------------------------------------------------------------
describe('Chunk 13b-8 — Reload & SIM history panels', () => {
  it('filters Reload History by type and search query and paginates >25 rows', async () => {
    const topups = Array.from({ length: 30 }, (_, index) => ({
      id: `t-${index}`,
      brand_id: index === 28 ? 'b2' : 'b1',
      brand_name: index === 28 ? 'Mobitel' : 'Dialog',
      amount: '100.00',
      source: 'DRAWER',
      business_date: '2026-01-15',
      notes: index === 28 ? 'special-note-28' : `topup-${index}`,
      created_by: 'admin',
      version: 1,
    }));
    const sales = [
      {
        id: 'cs-1',
        brand_id: 'b1',
        brand_name: 'Dialog',
        payment_method: 'CASH',
        amount: '500.00',
        business_date: '2026-01-15',
        notes: 'end-of-day-sale',
        created_by: 'admin',
        version: 1,
      },
    ];
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      if (path.startsWith('/reload-sim/topups')) return topups;
      if (path.startsWith('/reload-sim/customer-sales')) return sales;
      return [];
    });

    renderPanel(<ReloadHistoryPanel canEdit />);
    expect(await screen.findByText('topup-0')).toBeInTheDocument();
    expect(screen.getByText('end-of-day-sale')).toBeInTheDocument();
    expect(screen.queryByText('special-note-28')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 1–25 of 30')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('special-note-28')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search reload history'), {
      target: { value: 'special-note-28' },
    });
    expect(await screen.findByText('special-note-28')).toBeInTheDocument();
    expect(screen.queryByText('topup-0')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search reload history'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter by type'), {
      target: { value: 'CUSTOMER_SALES' },
    });
    expect(screen.queryByRole('heading', { name: 'Reload Top-ups' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reload Customer Sales' })).toBeInTheDocument();
  });

  it('filters SIM History by type and search query and hides edit for cashier', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/reload-sim/brands')) return BRANDS;
      if (path.startsWith('/reload-sim/sim-buys')) {
        return [
          {
            id: 'sb-1',
            brand_id: 'b1',
            brand_name: 'Dialog',
            unit_buy_price: '100.00',
            quantity: 5,
            total_cost: '500.00',
            drawer_effect: true,
            business_date: '2026-01-15',
            notes: 'buy-batch-alpha',
            created_by: 'cashier1',
            version: 1,
          },
        ];
      }
      if (path.startsWith('/reload-sim/sim-sales')) {
        return [
          {
            id: 'ss-1',
            brand_id: 'b2',
            brand_name: 'Mobitel',
            unit_sale_price: '200.00',
            quantity: 2,
            total_amount: '400.00',
            payment_method: 'ONLINE',
            business_date: '2026-01-15',
            notes: 'sale-batch-beta',
            created_by: 'cashier1',
            version: 1,
          },
        ];
      }
      return [];
    });

    renderPanel(<SimHistoryPanel canEdit={false} />);
    expect(await screen.findByText('buy-batch-alpha')).toBeInTheDocument();
    expect(screen.getByText('sale-batch-beta')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search SIM history'), {
      target: { value: 'Mobitel' },
    });
    expect(screen.queryByText('buy-batch-alpha')).not.toBeInTheDocument();
    expect(screen.getByText('sale-batch-beta')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'BUYS' } });
    expect(screen.queryByRole('heading', { name: 'SIM Sales' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'SIM Buys' })).toBeInTheDocument();
  });
});
