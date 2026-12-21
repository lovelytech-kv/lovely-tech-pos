import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { api, checkServerHealth } from '../api/client';
import { DashboardLayout } from './DashboardLayout';

const apiMock = vi.mocked(api);
const apiHealthMock = vi.mocked(checkServerHealth);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.documentElement.dataset.theme = 'light';
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/branch/public') return { name: 'Lovely Tech', developer_phone: null };
    if (path === '/day/status') return {};
    return {};
  });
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

  it('Chunk 16g — shows compact sidebar brand header and segmented header Theme toggle synced with ThemeProvider', async () => {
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
    const brandBtn = sidebar.querySelector('button.v0-brand') as HTMLButtonElement;
    expect(brandBtn).toBeInTheDocument();
    expect(brandBtn).toHaveAttribute('title', 'Lovely Tech');
    expect(sidebar.querySelector('.brand-mark')).toHaveTextContent('LT');
    expect(sidebar.querySelector('.brand-text')).toHaveTextContent('Lovely Tech');

    const themeGroup = screen.getByRole('group', { name: 'Theme' });
    expect(themeGroup).toBeInTheDocument();
    const lightBtn = screen.getByRole('button', { name: 'Light' });
    const systemBtn = screen.getByRole('button', { name: 'System' });
    const darkBtn = screen.getByRole('button', { name: 'Dark' });
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(darkBtn).toHaveAttribute('aria-pressed', 'false');
    // Top bar theme toggle is icon-only (no text labels).
    expect(lightBtn.textContent?.trim()).toBe('');
    expect(systemBtn.textContent?.trim()).toBe('');
    expect(darkBtn.textContent?.trim()).toBe('');
    expect(lightBtn).toHaveAttribute('title', 'Light');
    expect(systemBtn).toHaveAttribute('title', 'System');
    expect(darkBtn).toHaveAttribute('title', 'Dark');

    fireEvent.click(darkBtn);
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('ltpos_theme')).toBe('dark');

    fireEvent.click(systemBtn);
    expect(systemBtn).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('ltpos_theme')).toBe('system');

    fireEvent.click(lightBtn);
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('light');

    const toggle = screen.getByRole('button', { name: /sidebar/i });
    expect(toggle).toBeInTheDocument();
    const initialLabel = toggle.getAttribute('aria-label');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-label')).not.toBe(initialLabel);

    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    expect(onNavigate).toHaveBeenCalledWith('Items');
  });

  it('Chunk 16f — switches sidebar shop logo between light and dark theme logos', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/branch/public') {
        return {
          name: 'Apex Mobile',
          developer_phone: null,
          logo_base64: null,
          logo_mime: null,
          logo_base64_light: 'TElHSFQ=',
          logo_mime_light: 'image/png',
          logo_base64_dark: 'REFSSw==',
          logo_mime_dark: 'image/png',
        };
      }
      if (path === '/day/status') return {};
      return {};
    });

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

    const lightImg = await waitFor(() => {
      const img = document.querySelector('img.v0-brand-logo') as HTMLImageElement | null;
      expect(img).not.toBeNull();
      return img!;
    });
    expect(lightImg.getAttribute('src')).toBe('data:image/png;base64,TElHSFQ=');
    expect(document.querySelector('button.v0-brand')).toHaveAttribute('title', 'Apex Mobile');

    act(() => {
      document.documentElement.dataset.theme = 'dark';
    });

    await waitFor(() => {
      expect(document.querySelector('img.v0-brand-logo')?.getAttribute('src')).toBe(
        'data:image/png;base64,REFSSw==',
      );
    });
  });
});
