import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ShopProvider } from '../features/settings/ShopContext';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    api: vi.fn(async (path: string) => {
      if (path === '/branch/public') return { name: 'Lovely Tech', developer_phone: null };
      if (path === '/day/status') return {};
      return {};
    }),
    checkServerHealth: vi.fn(async () => ({ status: 'ok' })),
  };
});

import { checkServerHealth } from '../api/client';
import { DashboardLayout } from './DashboardLayout';

const apiHealthMock = vi.mocked(checkServerHealth);

beforeEach(() => {
  vi.clearAllMocks();
  apiHealthMock.mockResolvedValue({ status: 'ok' });
});

afterEach(() => cleanup());

describe('Chunk 13c — DashboardLayout top bar', () => {
  it('removes the top-bar Online status element but keeps header controls and sidebar status', async () => {
    const onLogout = vi.fn();
    const onNavigate = vi.fn();
    render(
      <ThemeProvider>
        <ShopProvider>
          <DashboardLayout
            user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'MAIN' }}
            activeKey="Dashboard"
            onNavigate={onNavigate}
            onLogout={onLogout}
            serverPermissions={[]}
            headerActions={<button type="button">Extra action</button>}
          >
            <div>Workspace content</div>
          </DashboardLayout>
        </ShopProvider>
      </ThemeProvider>,
    );

    await waitFor(() => expect(screen.getByRole('status', { name: 'LAN connected' })).toBeInTheDocument());
    const connectionStatus = screen.getByRole('status', { name: 'LAN connected' });
    expect(connectionStatus).toHaveAttribute('title', 'LAN connected');
    expect(connectionStatus).toHaveClass('connection-online');
    expect(connectionStatus.querySelector('.online-dot')).toBeInTheDocument();
    const label = connectionStatus.querySelector('.v0-connection-label');
    expect(label).toBeInTheDocument();
    expect(label).toHaveTextContent('LAN connected');
    expect(screen.queryByRole('button', { name: /Refresh permissions/i })).not.toBeInTheDocument();
    expect(document.querySelector('.header-status')).toBeNull();
    expect(screen.queryByText(/^(Online|Offline|Checking…)$/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Extra action' })).toBeInTheDocument();
    // Chunk 16 Part D: Logout lives inside the compact header user menu.
    fireEvent.click(screen.getByRole('button', { name: /User menu for Admin User/i }));
    expect(screen.getByRole('menuitem', { name: /Logout/i })).toBeInTheDocument();
    expect(screen.getByText('Workspace content')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /Logout/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows a compact red offline status with an accessible label when the server is unreachable', async () => {
    apiHealthMock.mockRejectedValueOnce(new Error('offline'));
    render(
      <ThemeProvider>
        <ShopProvider>
          <DashboardLayout
            user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'MAIN' }}
            activeKey="Dashboard"
            onNavigate={vi.fn()}
            onLogout={vi.fn()}
            serverPermissions={[]}
          >
            <div>Workspace content</div>
          </DashboardLayout>
        </ShopProvider>
      </ThemeProvider>,
    );

    const offlineStatus = await screen.findByRole('status', { name: 'LAN offline' });
    expect(offlineStatus).toHaveClass('connection-offline');
    expect(offlineStatus).toHaveAttribute('title', 'LAN offline');
    expect(offlineStatus.querySelector('.online-dot')).toBeInTheDocument();
    const label = offlineStatus.querySelector('.v0-connection-label');
    expect(label).toBeInTheDocument();
    expect(label).toHaveTextContent('LAN offline');
    expect(screen.queryByRole('button', { name: /Refresh permissions/i })).not.toBeInTheDocument();
  });

  it('Chunk 13b-8 — removes duplicate sidebar top brand while keeping toggle and nav items', async () => {
    const onNavigate = vi.fn();
    render(
      <ThemeProvider>
        <ShopProvider>
          <DashboardLayout
            user={{ display_name: 'Admin User', role: 'ADMIN', branch_id: 'MAIN' }}
            activeKey="Dashboard"
            onNavigate={onNavigate}
            onLogout={vi.fn()}
            serverPermissions={[]}
          >
            <div>Workspace content</div>
          </DashboardLayout>
        </ShopProvider>
      </ThemeProvider>,
    );

    await waitFor(() => expect(screen.getByRole('status', { name: 'LAN connected' })).toBeInTheDocument());
    const sidebar = document.querySelector('aside.v0-sidebar') as HTMLElement;
    expect(sidebar).toBeInTheDocument();
    expect(sidebar.querySelector('.v0-brand')).toBeNull();
    expect(sidebar.querySelector('.brand-mark')).toBeNull();
    expect(sidebar.querySelector('.brand-text')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go to dashboard' })).not.toBeInTheDocument();
    expect(sidebar).not.toHaveTextContent(/POS System/i);

    const toggle = screen.getByRole('button', { name: /sidebar/i });
    expect(toggle).toBeInTheDocument();
    const initialLabel = toggle.getAttribute('aria-label');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-label')).not.toBe(initialLabel);

    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    expect(onNavigate).toHaveBeenCalledWith('Items');
  });
});
