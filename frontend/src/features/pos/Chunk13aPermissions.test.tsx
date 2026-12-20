import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../settings/ShopContext', () => ({
  useShopProfile: () => ({
    profile: null,
    loading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
    getShopName: () => 'Test Shop',
    getLogoDataUrl: () => null,
    getDeveloperPhone: () => '',
  }),
}));

import { api } from '../../api/client';
import { useMyPermissions, notifyPermissionsChanged } from '../../hooks/useMyPermissions';
import { ItemsWorkspace } from '../items/ItemsWorkspace';
import { ReturnsWorkspace } from '../returns/ReturnsWorkspace';
import { Login } from '../auth/Login';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

function installWorkspaceApi(getPermissions: () => string[]) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/permissions/mine') return getPermissions().map((code) => ({ code, name: code }));
    if (path.startsWith('/items/admin-list')) return [];
    if (path === '/items/masters') return { categories: [], item_types: [] };
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    if (path.startsWith('/exchanges')) return [];
    return [];
  });
}

describe('Chunk 13a — permission refresh + UI gating', () => {
  it('refetches /permissions/mine on window focus and on the permissions-changed event', async () => {
    let rows = [{ code: 'STOCK_VIEW' }];
    apiMock.mockImplementation(async (path: string) => (path === '/permissions/mine' ? rows : []));

    const { result } = renderHook(() => useMyPermissions());
    await waitFor(() => expect(result.current).toEqual(['STOCK_VIEW']));

    rows = [{ code: 'ITEM_ADD' }];
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(result.current).toEqual(['ITEM_ADD']));

    rows = [{ code: 'RETURN_CREATE' }];
    act(() => {
      notifyPermissionsChanged();
    });
    await waitFor(() => expect(result.current).toEqual(['RETURN_CREATE']));
  });

  it('hides Add Item for a cashier without permission and shows it after a live grant', async () => {
    let permissions: string[] = [];
    installWorkspaceApi(() => permissions);

    render(<ModalProvider><ItemsWorkspace isAdmin={false} onError={vi.fn()} /></ModalProvider>);
    await screen.findByText('No items yet');
    expect(screen.queryByRole('button', { name: /Add Item/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add First Item/i })).not.toBeInTheDocument();

    permissions = ['ITEM_ADD'];
    act(() => {
      notifyPermissionsChanged();
    });
    expect(await screen.findByRole('button', { name: /Add Item/i })).toBeInTheDocument();
  });

  it('gates the returns workspace behind RETURN_CREATE and reacts to a grant', async () => {
    let permissions: string[] = [];
    installWorkspaceApi(() => permissions);

    render(<ModalProvider><ReturnsWorkspace isAdmin={false} onError={vi.fn()} /></ModalProvider>);
    expect(await screen.findByText(/Returns unavailable/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Process Exchange/i })).not.toBeInTheDocument();

    permissions = ['RETURN_CREATE'];
    act(() => {
      notifyPermissionsChanged();
    });
    expect(await screen.findByRole('button', { name: /Process Exchange/i })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Create Return/i })[0]);
    fireEvent.change(await screen.findByPlaceholderText(/Completed sale ID/i), { target: { value: 'INV-1' } });
    expect(screen.getByRole('button', { name: /Find Sale/i })).toBeEnabled();
  });

  it('shows a permissions-changed / session-ended notice on the login screen after a 401 event', async () => {
    render(<Login onLogin={vi.fn()} />);
    act(() => {
      window.dispatchEvent(new CustomEvent('ltpos:session-expired', {
        detail: { message: 'Your permissions changed. Please login again.', reason: 'permissions_changed' },
      }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Your permissions changed. Please login again.');

    act(() => {
      window.dispatchEvent(new CustomEvent('ltpos:session-expired', {
        detail: { reason: 'session_expired' },
      }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Session ended — please login again.');
  });
});
