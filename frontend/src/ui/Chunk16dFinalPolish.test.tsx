import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
const currentUserMock = vi.fn(() => ({ user_id: 'u-admin', username: 'admin', role: 'ADMIN' }));

vi.mock('../api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  currentUser: () => currentUserMock(),
}));

import { ModalProvider } from '../ui/modals';
import { ItemsWorkspace } from '../features/items/ItemsWorkspace';
import { RolePermissionsManager } from '../features/users/RolePermissionsManager';
import { UserPermissionsModal } from '../features/users/UserPermissionsModal';
import { notifyPermissionsChanged } from '../hooks/useMyPermissions';

function mockItemsApi(getPermissions: () => string[]) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/permissions/mine') {
      return getPermissions().map((code) => ({ code, name: code }));
    }
    if (path.startsWith('/items/admin-list?kind=POS')) {
      return [
        {
          item_id: 'item-1',
          item_code: 'POS00001',
          description: 'Tempered Glass',
          brand: null,
          model: null,
          compatible_models: null,
          category_id: 'cat-1',
          item_type_id: null,
          item_kind: 'POS',
          tracking_method: 'QUANTITY_FIFO',
          compatibility_mode: null,
          brand_id: null,
          brand_name: null,
          model_id: null,
          model_name: null,
          item_compatibility: [],
          master_sale_price: 500,
          low_stock_threshold: 5,
          version: 1,
          is_active: true,
          barcodes: [],
          warranty_default: null,
        },
      ];
    }
    if (path.startsWith('/items/admin-list')) return [];
    if (path === '/items/masters') {
      return {
        categories: [{ id: 'cat-1', name: 'Accessories', parent_id: null, category_kind: 'POS' }],
        item_types: [],
      };
    }
    if (path === '/inventory/summary') return [{ item_id: 'item-1', stock: 10 }];
    if (path.startsWith('/brands')) return [{ id: 'b-1', name: 'Samsung', is_active: true }];
    if (path.startsWith('/phone-models')) return [{ id: 'm-1', brand_id: 'b-1', name: 'Galaxy A15', is_active: true }];
    return [];
  });
}

describe('Chunk 16d — Part A: ITEM_CATEGORY_MANAGE permission flow & inline gating', () => {
  beforeEach(() => {
    apiMock.mockReset();
    currentUserMock.mockReturnValue({ user_id: 'u-admin', username: 'admin', role: 'ADMIN' });
  });

  it('toggles category/brand management buttons live on revoke and re-grant with no extra approval step', async () => {
    let perms = ['ITEM_VIEW', 'ITEM_CATEGORY_MANAGE'];
    mockItemsApi(() => perms);

    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('Tempered Glass');
    expect(screen.getByRole('button', { name: /Manage Categories & Types/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manage Brands & Models/i })).toBeInTheDocument();

    // Admin revokes ITEM_CATEGORY_MANAGE -> UI hides buttons on refresh/re-login.
    perms = ['ITEM_VIEW'];
    await act(async () => {
      notifyPermissionsChanged();
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Manage Categories & Types/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Manage Brands & Models/i })).not.toBeInTheDocument();
    });

    // Admin grants ITEM_CATEGORY_MANAGE back -> UI shows buttons immediately (no approval prompt).
    perms = ['ITEM_VIEW', 'ITEM_CATEGORY_MANAGE'];
    await act(async () => {
      notifyPermissionsChanged();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Manage Categories & Types/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Manage Brands & Models/i })).toBeInTheDocument();
    });
  });

  it('hides inline + New category/type and + Add new brand/model controls when cashier lacks ITEM_CATEGORY_MANAGE', async () => {
    mockItemsApi(() => ['ITEM_VIEW', 'ITEM_ADD', 'ITEM_EDIT']);

    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('Tempered Glass');
    fireEvent.click(screen.getByRole('button', { name: /Add Item/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: '+ New' })).not.toBeInTheDocument();

    // Switch to Repair Item -> Model Specific compatibility to verify inline brand/model pickers hide add options.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Repair Item' }));
    const compatSelect = await within(dialog).findByLabelText(/Compatibility mode/i);
    fireEvent.change(compatSelect, { target: { value: 'MODEL_SPECIFIC' } });
    const brandSelect = within(dialog).getByLabelText('Compatibility brand');
    expect(within(brandSelect).queryByText('+ Add new brand')).not.toBeInTheDocument();
    fireEvent.change(brandSelect, { target: { value: 'b-1' } });
    const modelSelect = within(dialog).getByLabelText('Compatible model');
    expect(within(modelSelect).queryByText('+ Add new model')).not.toBeInTheDocument();
  });

  it('shows inline + New category/type and + Add new brand/model controls when cashier holds ITEM_CATEGORY_MANAGE', async () => {
    mockItemsApi(() => ['ITEM_VIEW', 'ITEM_ADD', 'ITEM_CATEGORY_MANAGE']);

    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin={false} onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('Tempered Glass');
    fireEvent.click(screen.getByRole('button', { name: /Add Item/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('button', { name: '+ New' })).toHaveLength(2);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Repair Item' }));
    const compatSelect = await within(dialog).findByLabelText(/Compatibility mode/i);
    fireEvent.change(compatSelect, { target: { value: 'MODEL_SPECIFIC' } });
    const brandSelect = within(dialog).getByLabelText('Compatibility brand');
    expect(within(brandSelect).getByText('+ Add new brand')).toBeInTheDocument();
    fireEvent.change(brandSelect, { target: { value: 'b-1' } });
    const modelSelect = within(dialog).getByLabelText('Compatible model');
    expect(within(modelSelect).getByText('+ Add new model')).toBeInTheDocument();
  });

  it('keeps admin bypass working even if /permissions/mine returns empty list', async () => {
    mockItemsApi(() => []);

    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );

    await screen.findByText('Tempered Glass');
    expect(screen.getByRole('button', { name: /Manage Categories & Types/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manage Brands & Models/i })).toBeInTheDocument();
  });
});

describe('Chunk 16d — Part B: Single Save button in RolePermissionsManager & UserPermissionsModal', () => {
  beforeEach(() => {
    apiMock.mockReset();
    currentUserMock.mockReturnValue({ user_id: 'u-admin', username: 'admin', role: 'ADMIN' });
  });

  it('renders only one save button in RolePermissionsManager and saves updated role permissions', async () => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/admin/roles') {
        return [{ role_id: 'r-cashier', code: 'CASHIER', name: 'Cashier', permissions: ['ITEM_VIEW'] }];
      }
      if (path === '/admin/permissions') {
        return [
          { code: 'ITEM_VIEW', name: 'View Items', description: 'View items' },
          { code: 'ITEM_CATEGORY_MANAGE', name: 'Manage Categories & Brands', description: 'Manage categories' },
        ];
      }
      if (path.startsWith('/admin/roles/r-cashier/permissions') && init?.method === 'PUT') {
        return { role_id: 'r-cashier', permissions: ['ITEM_CATEGORY_MANAGE', 'ITEM_VIEW'], sessions_invalidated: true };
      }
      return [];
    });

    render(
      <ModalProvider>
        <RolePermissionsManager onClose={vi.fn()} />
      </ModalProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Manage roles' });
    await within(dialog).findByText('Manage Categories & Brands');

    // Only one Save button; no duplicate "Save Role" button in .role-editor-head.
    const saveButtons = within(dialog).getAllByRole('button', { name: /Save/i });
    expect(saveButtons).toHaveLength(1);
    expect(saveButtons[0]).toHaveTextContent('Save Permissions');
    expect(saveButtons[0]).toHaveClass('btn-primary', 'btn-md');
    expect(within(dialog).queryByRole('button', { name: /Save Role/i })).not.toBeInTheDocument();

    // Role header still displays name, code badge, and enabled count clearly.
    const head = dialog.querySelector('.role-editor-head') as HTMLElement;
    expect(head).toBeInTheDocument();
    expect(within(head).getByText('Cashier')).toBeInTheDocument();
    expect(within(head).getByText('CASHIER')).toBeInTheDocument();
    expect(within(head).getByText('1 of 2 enabled')).toBeInTheDocument();

    // Toggle ITEM_CATEGORY_MANAGE and save via sticky footer button.
    fireEvent.click(within(dialog).getByLabelText('Manage Categories & Brands'));
    fireEvent.click(saveButtons[0]);

    const promptDialog = await screen.findByRole('dialog', { name: /Admin re-authentication/i });
    const passwordInput = promptDialog.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(passwordInput, { target: { value: 'Secret#123' } });
    fireEvent.click(within(promptDialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const putCall = apiMock.mock.calls.find(
        ([path, init]) =>
          typeof path === 'string' &&
          path.includes('/admin/roles/r-cashier/permissions?admin_password=Secret%23123') &&
          (init as RequestInit | undefined)?.method === 'PUT',
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(String((putCall?.[1] as RequestInit).body));
      expect(body.permission_codes.sort()).toEqual(['ITEM_CATEGORY_MANAGE', 'ITEM_VIEW']);
    });
  });

  it('renders only one save button in UserPermissionsModal sticky footer', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/admin/roles') {
        return [{ role_id: 'r-cashier', code: 'CASHIER', name: 'Cashier', permissions: ['ITEM_VIEW'] }];
      }
      if (path === '/admin/permissions') {
        return [
          { code: 'ITEM_VIEW', name: 'View Items', description: 'View items' },
          { code: 'ITEM_CATEGORY_MANAGE', name: 'Manage Categories & Brands', description: 'Manage categories' },
        ];
      }
      return [];
    });

    render(
      <ModalProvider>
        <UserPermissionsModal
          user={{
            user_id: 'u-cashier',
            username: 'cashier1',
            display_name: 'Cashier One',
            role: 'CASHIER',
            role_id: 'r-cashier',
            branch_id: 'b-1',
            is_active: true,
            must_change_password: false,
            discount_limit_percent: 0,
            version: 1,
            created_at: null,
            last_login_at: null,
            failed_login_count: 0,
            locked_until: null,
            override_permissions: ['ITEM_VIEW'],
          }}
          onClose={vi.fn()}
          onSuccess={vi.fn()}
        />
      </ModalProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: /Edit permissions for cashier1/i });
    await within(dialog).findByText('Manage Categories & Brands');
    const saveButtons = within(dialog).getAllByRole('button', { name: /Save/i });
    expect(saveButtons).toHaveLength(1);
    expect(saveButtons[0].closest('.role-permissions-footer')).toBeTruthy();
  });
});
