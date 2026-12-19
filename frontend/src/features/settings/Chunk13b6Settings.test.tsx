import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsPanel } from './SettingsPanel';
import { ThemeProvider } from '../../theme/ThemeProvider';
import { ShopProvider } from './ShopContext';
import { ModalProvider } from '../../ui/modals';
import { getNavForRole } from '../../config/navigation';

vi.mock('../../api/client', () => ({
  api: vi.fn(),
  apiLocal: vi.fn(),
  checkServerHealth: vi.fn().mockResolvedValue({ status: 'ok', version: '1.1.0' }),
  currentUser: vi.fn().mockReturnValue({ role: 'ADMIN', display_name: 'Admin' }),
}));

vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('./ShopProfile', () => ({
  ShopProfile: () => <div data-testid="mock-shop-profile">ShopProfile</div>,
}));
vi.mock('./InvoiceTemplatesCard', () => ({
  InvoiceTemplatesCard: () => <div data-testid="mock-invoice-templates">InvoiceTemplates</div>,
}));
vi.mock('./MachineSettings', () => ({
  MachineSettings: () => <div data-testid="mock-machine-settings">MachineSettings</div>,
}));
vi.mock('./StartupSettings', () => ({
  StartupSettings: () => <div data-testid="mock-startup-settings">StartupSettings</div>,
}));
vi.mock('./SessionTimeoutSettings', () => ({
  SessionTimeoutSettings: () => <div data-testid="mock-session-timeout">SessionTimeout</div>,
}));
vi.mock('../users/RecoveryCodesPanel', () => ({
  RecoveryCodesPanel: () => <div data-testid="mock-recovery-codes">RecoveryCodes</div>,
}));
vi.mock('./AboutCard', () => ({
  AboutCard: () => <div data-testid="mock-about">AboutCard</div>,
}));

import { api } from '../../api/client';

const apiMock = vi.mocked(api);

function renderSettings(isAdmin: boolean, permissions: string[] = []) {
  return render(
    <ThemeProvider>
      <ShopProvider>
        <ModalProvider>
          <SettingsPanel isAdmin={isAdmin} permissions={permissions} />
        </ModalProvider>
      </ShopProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.documentElement.dataset.density = 'comfortable';
  apiMock.mockImplementation(async (path: string, opts?: RequestInit) => {
    if (path === '/preferences/pos' && (!opts?.method || opts.method === 'GET')) {
      return {
        default_discount_method: 'RS',
        invoice_auto_print: true,
        default_payment_method: 'CASH',
      };
    }
    if (path === '/preferences/pos' && opts?.method === 'PUT') {
      return {
        default_discount_method: 'RS',
        invoice_auto_print: true,
        default_payment_method: 'CASH',
        ...(opts.body ? JSON.parse(String(opts.body)) : {}),
      };
    }
    return {};
  });
});

describe('Chunk 13b-6 — Settings cleanup, permissions, compact & preferences', () => {
  it('shows only genuine settings for Admin without duplicate operational tools', () => {
    renderSettings(true);

    expect(screen.getByText('Shop Profile')).toBeInTheDocument();
    expect(screen.getByText('Invoice Templates')).toBeInTheDocument();
    expect(screen.getByText('Machine & Server')).toBeInTheDocument();
    expect(screen.getByText('Security')).toBeInTheDocument();
    expect(screen.getByText('Preferences')).toBeInTheDocument();
    expect(screen.getByText('Appearance')).toBeInTheDocument();
    expect(screen.getByText('About')).toBeInTheDocument();

    // Removed duplicates / relocated sections
    expect(screen.queryByText('Categories & Item Types')).not.toBeInTheDocument();
    expect(screen.queryByText('Administration & Controls')).not.toBeInTheDocument();
    expect(screen.queryByText('Backup & Integrations')).not.toBeInTheDocument();
    expect(screen.queryByText('Expense Categories')).not.toBeInTheDocument();
    expect(screen.queryByText('Stock Adjustment')).not.toBeInTheDocument();
    expect(screen.queryByText('Damage / Loss Records')).not.toBeInTheDocument();
    expect(screen.queryByText('Void Sale')).not.toBeInTheDocument();
  });

  it('shows only Preferences, Appearance, and About to Cashier', () => {
    renderSettings(false, []);

    expect(screen.getByText('Preferences')).toBeInTheDocument();
    expect(screen.getByText('Appearance')).toBeInTheDocument();
    expect(screen.getByText('About')).toBeInTheDocument();

    expect(screen.queryByText('Shop Profile')).not.toBeInTheDocument();
    expect(screen.queryByText('Invoice Templates')).not.toBeInTheDocument();
    expect(screen.queryByText('Machine & Server')).not.toBeInTheDocument();
    expect(screen.queryByText('Security')).not.toBeInTheDocument();
  });

  it('allows custom-permission user with ADMIN_PANEL to see admin settings sections', () => {
    renderSettings(false, ['ADMIN_PANEL']);

    expect(screen.getByText('Shop Profile')).toBeInTheDocument();
    expect(screen.getByText('Invoice Templates')).toBeInTheDocument();
    expect(screen.getByText('Machine & Server')).toBeInTheDocument();
    expect(screen.getByText('Security')).toBeInTheDocument();
  });

  it('keeps Settings visible in navigation for Cashier', () => {
    const items = getNavForRole('CASHIER', []);
    expect(items.some((item) => item.key === 'Settings')).toBe(true);
  });

  it('persists compact density toggle and updates data-density attribute', () => {
    renderSettings(false, []);

    const checkbox = screen.getByRole('checkbox', { name: /Compact mode/i });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);

    expect(checkbox).toBeChecked();
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(localStorage.getItem('ltpos_density')).toBe('compact');
  });

  it('saves per-user POS preferences via PUT /preferences/pos', async () => {
    renderSettings(false, []);

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/preferences/pos');
    });

    fireEvent.click(screen.getByRole('radio', { name: /Percentage discount/i }));
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        '/preferences/pos',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ default_discount_method: 'PERCENT' }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('radio', { name: /Card/i }));
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        '/preferences/pos',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ default_payment_method: 'CARD' }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-print receipt after sale complete/i }));
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        '/preferences/pos',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ invoice_auto_print: false }),
        }),
      );
    });
  });
});
