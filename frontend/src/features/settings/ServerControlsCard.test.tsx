import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ServerControlsCard } from './ServerControlsCard';
import { SettingsPanel } from './SettingsPanel';
import { ThemeProvider } from '../../theme/ThemeProvider';
import { ShopProvider } from './ShopContext';
import { ModalProvider } from '../../ui/modals';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  api: vi.fn(),
  apiLocal: vi.fn(),
  checkServerHealth: vi.fn().mockResolvedValue({ status: 'ok', version: '1.1.0' }),
  currentUser: vi.fn().mockReturnValue({ username: 'admin', role: 'ADMIN', display_name: 'Admin' }),
}));

vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('./ShopProfile', () => ({ ShopProfile: () => <div>ShopProfile</div> }));
vi.mock('./InvoiceTemplatesCard', () => ({ InvoiceTemplatesCard: () => <div>InvoiceTemplates</div> }));
vi.mock('./MachineSettings', () => ({ MachineSettings: () => <div>MachineSettings</div> }));
vi.mock('./StartupSettings', () => ({ StartupSettings: () => <div>StartupSettings</div> }));
vi.mock('./SessionTimeoutSettings', () => ({ SessionTimeoutSettings: () => <div>SessionTimeout</div> }));
vi.mock('../users/RecoveryCodesPanel', () => ({ RecoveryCodesPanel: () => <div>RecoveryCodes</div> }));
vi.mock('./AboutCard', () => ({ AboutCard: () => <div>AboutCard</div> }));

import { invoke } from '@tauri-apps/api/core';
import { api, currentUser } from '../../api/client';
import { toast } from '../../ui/toast';

const invokeMock = vi.mocked(invoke);
const apiMock = vi.mocked(api);
const currentUserMock = vi.mocked(currentUser);
const toastMock = vi.mocked(toast);

describe('Chunk 14 — ServerControlsCard', () => {
  let originalLocation: Location;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      value: { protocol: 'tauri:', hostname: 'localhost' },
      writable: true,
      configurable: true,
    });
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'SERVER';
    currentUserMock.mockReturnValue({
      username: 'admin',
      role: 'ADMIN',
      display_name: 'Admin',
    } as ReturnType<typeof currentUser>);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'backend_status') return 'running';
      if (cmd === 'shutdown_server_backend') return undefined;
      if (cmd === 'restart_server_backend') return 4242;
      if (cmd === 'get_machine_role') return 'SERVER';
      return undefined;
    });
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/auth/login') {
        return { access_token: 'ephemeral-token', role: 'ADMIN' };
      }
      if (path === '/preferences/pos') {
        return { default_discount_method: 'RS', invoice_auto_print: true, default_payment_method: 'CASH' };
      }
      if (path === '/machine/identity') {
        return { machine_role: 'SERVER' };
      }
      return {};
    });
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
    globalThis.fetch = realFetch;
  });

  it('shows Server Controls for Admin on SERVER role', async () => {
    render(<ServerControlsCard isAdmin />);

    expect(await screen.findByRole('heading', { name: 'Server Controls' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('server-backend-status')).toHaveTextContent('Running'));
    expect(screen.getByText(/Closing the frontend keeps the backend running/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Shutdown Server Backend' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Restart Server Backend' })).toBeEnabled();
  });

  it('hides Server Controls for Cashier', async () => {
    const { container } = render(<ServerControlsCard isAdmin={false} />);
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Server Controls' })).not.toBeInTheDocument();
  });

  it('hides Server Controls on CLIENT role', async () => {
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
    const { container } = render(<ServerControlsCard isAdmin />);
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Server Controls' })).not.toBeInTheDocument();
  });

  it('requires admin role + ADMIN_PANEL in SettingsPanel', async () => {
    const { unmount } = render(
      <ThemeProvider>
        <ShopProvider>
          <ModalProvider>
            <SettingsPanel isAdmin={false} permissions={['ADMIN_PANEL']} />
          </ModalProvider>
        </ShopProvider>
      </ThemeProvider>,
    );
    expect(screen.queryByRole('heading', { name: 'Server Controls' })).not.toBeInTheDocument();
    unmount();

    render(
      <ThemeProvider>
        <ShopProvider>
          <ModalProvider>
            <SettingsPanel isAdmin permissions={['ADMIN_PANEL']} />
          </ModalProvider>
        </ShopProvider>
      </ThemeProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Server Controls' })).toBeInTheDocument();
  });

  it('prompts for admin re-auth before shutting down the backend', async () => {
    render(<ServerControlsCard isAdmin />);

    fireEvent.click(await screen.findByRole('button', { name: 'Shutdown Server Backend' }));
    expect(await screen.findByRole('dialog', { name: 'Shutdown Server Backend' })).toBeInTheDocument();
    expect(screen.getByText(/Clients will not be able to connect/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Admin password'), { target: { value: 'Secret123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Shutdown' }));

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith(
      '/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'Secret123!' }),
        skipAuthLogout: true,
      }),
    ));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('shutdown_server_backend'));
    expect(toastMock.success).toHaveBeenCalledWith('Server backend stopped.');
    expect(await screen.findByTestId('server-backend-status')).toHaveTextContent('Stopped');
  });

  it('blocks shutdown when admin re-auth fails', async () => {
    apiMock.mockRejectedValueOnce(new Error('Invalid username or password'));
    render(<ServerControlsCard isAdmin />);

    fireEvent.click(await screen.findByRole('button', { name: 'Shutdown Server Backend' }));
    fireEvent.change(await screen.findByLabelText('Admin password'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Shutdown' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid username or password');
    expect(invokeMock).not.toHaveBeenCalledWith('shutdown_server_backend');
  });

  it('prompts for admin re-auth before restarting the backend', async () => {
    render(<ServerControlsCard isAdmin />);

    fireEvent.click(await screen.findByRole('button', { name: 'Restart Server Backend' }));
    expect(await screen.findByRole('dialog', { name: 'Restart Server Backend' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Admin password'), { target: { value: 'Secret123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Restart' }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('restart_server_backend'));
    expect(toastMock.success).toHaveBeenCalledWith('Server backend restarting...');
  });

  it('updates backend status during periodic polling', async () => {
    vi.useFakeTimers();
    let status = 'running';
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'backend_status') return status;
      return undefined;
    });

    render(<ServerControlsCard isAdmin />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('server-backend-status')).toHaveTextContent('Running');

    status = 'stopped';
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(screen.getByTestId('server-backend-status')).toHaveTextContent('Stopped');
  });

  it('BUG 32: hides Server Controls when local role is UNKNOWN even if identity returns SERVER', async () => {
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_machine_role') return 'UNKNOWN';
      return undefined;
    });
    const { container } = render(<ServerControlsCard isAdmin />);
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Server Controls' })).not.toBeInTheDocument();
  });
});
