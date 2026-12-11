import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from './test-utils';
import { waitFor } from '@testing-library/dom';
import { AdminManualServerPanel } from './components/AdminManualServerPanel';
import { DiscoveryStatus } from './components/DiscoveryStatus';
import { MANUAL_VERIFY_ERROR } from './services/discovery';
import { SettingsPanel } from './features/settings/SettingsPanel';
import { ThemeProvider } from './theme/ThemeProvider';
import { ShopProvider } from './features/settings/ShopContext';
import { ModalProvider } from './ui/modals';

vi.mock('./api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/client')>();
  const mockApi = vi.fn(async (path: string) => {
    if (path === '/machine/identity') {
      return {
        machine_role: 'CLIENT',
        machine_name: 'CLIENT',
        server_url: 'http://192.168.1.50:8000',
        registered_at: '2026-01-01T00:00:00Z',
        last_seen_at: null,
      };
    }
    if (path === '/branch/public') {
      return { name: 'Lovely Tech', developer_phone: null };
    }
    throw new Error(`Unmocked API ${path}`);
  });
  const mockApiLocal = vi.fn(async (path: string) => {
    if (path === '/system/autostart') {
      return {
        enabled: false,
        supported: true,
        platform: 'win32',
        machine_role: 'SERVER',
        registry_client_present: false,
        registry_backend_present: false,
        client_command: null,
        backend_command: null,
        stored_enabled: false,
        updated_at: null,
        error: null,
      };
    }
    throw new Error(`Unmocked local API ${path}`);
  });
  return {
    ...actual,
    api: mockApi,
    apiLocal: mockApiLocal,
    ensureApiBaseResolved: vi.fn(),
    resetApiBaseResolution: vi.fn(),
    configureManualServer: vi.fn(),
  };
});

import { ensureApiBaseResolved, resetApiBaseResolution, configureManualServer } from './api/client';

const mockDiscoveryInfo = {
  product: 'Lovely Tech POS System',
  protocol_version: '1.0.0',
  api_version: '1',
  app_version: '0.4.0',
  instance_id: 'abcdef01-2345-6789-abcd-ef0123456789',
  branch_code: 'SHOP-A',
};

describe('startup discovery UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading then continues after discovery success', async () => {
    const mockEnsure = vi.mocked(ensureApiBaseResolved);
    mockEnsure.mockResolvedValue('http://192.168.1.100:8000/api/v1');
    const onReady = vi.fn();
    render(<DiscoveryStatus onReady={onReady} onConfigureManual={vi.fn()} />);
    expect(screen.getByText('Discovering POS server')).toBeInTheDocument();
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it('shows server-not-found state on discovery failure', async () => {
    const mockEnsure = vi.mocked(ensureApiBaseResolved);
    mockEnsure.mockRejectedValue(new Error('No servers found'));
    render(<DiscoveryStatus onReady={vi.fn()} onConfigureManual={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('POS server not found')).toBeInTheDocument());
    expect(screen.getByText('Retry Discovery')).toBeInTheDocument();
  });

  it('retry resets resolution and retries', async () => {
    const mockEnsure = vi.mocked(ensureApiBaseResolved);
    const mockReset = vi.mocked(resetApiBaseResolution);
    mockEnsure.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('http://server:8000/api/v1');
    mockReset.mockResolvedValue(undefined);
    const onReady = vi.fn();
    render(<DiscoveryStatus onReady={onReady} onConfigureManual={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('POS server not found')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Retry Discovery'));
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    expect(mockReset).toHaveBeenCalled();
  });

  it('keeps Force Manual Connection clickable while identity verification is pending (Chunk 44)', async () => {
    const mockEnsure = vi.mocked(ensureApiBaseResolved);
    mockEnsure.mockImplementation(() => new Promise<string>(() => {}));
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
    const onConfigureManual = vi.fn();
    render(<DiscoveryStatus onReady={vi.fn()} onConfigureManual={onConfigureManual} />);

    const button = screen.getByText('Force Manual Connection');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onConfigureManual).toHaveBeenCalled();

    cleanup();
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
  });

  it('opens manual configuration with an error after a 5s identity timeout (Chunk 44)', async () => {
    vi.useFakeTimers();
    try {
      const mockEnsure = vi.mocked(ensureApiBaseResolved);
      mockEnsure.mockImplementation(() => new Promise<string>(() => {}));
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
      const onConfigureManual = vi.fn();
      render(<DiscoveryStatus onReady={vi.fn()} onConfigureManual={onConfigureManual} />);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(onConfigureManual).toHaveBeenCalledWith(MANUAL_VERIFY_ERROR);
    } finally {
      cleanup();
      delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
      vi.useRealTimers();
    }
  });
});

describe('Admin manual fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows Admin to access manual fallback from Settings', async () => {
    render(<ThemeProvider><ShopProvider><ModalProvider><SettingsPanel isAdmin={true} /></ModalProvider></ShopProvider></ThemeProvider>);
    const manualButton = await screen.findByText('Configure server manually');
    fireEvent.click(manualButton);
    await waitFor(() => expect(screen.getByText('Manual server configuration')).toBeInTheDocument());
  });

  it('does not expose manual fallback to Cashier', () => {
    render(<ThemeProvider><ShopProvider><ModalProvider><SettingsPanel isAdmin={false} /></ModalProvider></ShopProvider></ThemeProvider>);
    expect(screen.queryByText('Configure server manually')).not.toBeInTheDocument();
  });

  it('shows the verification error passed by the discovery timeout (Chunk 44)', () => {
    render(
      <AdminManualServerPanel
        initialError={MANUAL_VERIFY_ERROR}
        onConfigured={vi.fn()}
        onBack={vi.fn()}
        onRetry={async () => {}}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(MANUAL_VERIFY_ERROR);
  });

  it('rejects manual candidate with identity mismatch', async () => {
    const mockConfigure = vi.mocked(configureManualServer);
    mockConfigure.mockRejectedValue(new Error('Manual server at http://x:8000/api/v1 is not a Lovely Tech POS server: the required identity fields (product, instance_id, protocol_version, api_version, app_version, branch_code) are missing.'));
    render(<AdminManualServerPanel onConfigured={vi.fn()} onBack={vi.fn()} onRetry={async () => {}} />);
    const input = screen.getByPlaceholderText(/http:\/\/192.168.1.50:8000/);
    fireEvent.change(input, { target: { value: 'http://192.168.1.50:8000' } });
    fireEvent.click(screen.getByText('Connect to server'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not a Lovely Tech POS server/));
  });

  it('accepts a valid manually configured server', async () => {
    const mockConfigure = vi.mocked(configureManualServer);
    mockConfigure.mockResolvedValue({ baseUrl: 'http://192.168.1.50:8000/api/v1', identity: mockDiscoveryInfo });
    const onConfigured = vi.fn();
    render(<AdminManualServerPanel onConfigured={onConfigured} onBack={vi.fn()} onRetry={async () => {}} />);
    const input = screen.getByPlaceholderText(/http:\/\/192.168.1.50:8000/);
    fireEvent.change(input, { target: { value: 'http://192.168.1.50:8000' } });
    fireEvent.click(screen.getByText('Connect to server'));
    await waitFor(() => expect(onConfigured).toHaveBeenCalled());
  });
});