import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StartupSettings } from './StartupSettings';

vi.mock('../../api/client', () => ({ apiLocal: vi.fn() }));

import { apiLocal } from '../../api/client';

const apiLocalMock = vi.mocked(apiLocal);

const status = (overrides: Record<string, unknown> = {}) => ({
  enabled: false,
  supported: true,
  platform: 'windows',
  machine_role: 'SERVER',
  registry_client_present: false,
  registry_backend_present: false,
  client_command: null,
  backend_command: null,
  stored_enabled: false,
  updated_at: null,
  error: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  apiLocalMock.mockResolvedValue(status());
});

describe('StartupSettings', () => {
  it('shows the current state and an editable toggle to an admin', async () => {
    render(<StartupSettings isAdmin />);
    expect(await screen.findByText(/Autostart: Disabled/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Start automatically/i })).toBeEnabled();
  });

  it('keeps a cashier read-only', async () => {
    render(<StartupSettings isAdmin={false} />);
    expect(await screen.findByText(/Only an administrator can change this setting/)).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Start automatically/i })).toBeDisabled();
  });

  it('asks for re-auth and saves the new state for an admin', async () => {
    apiLocalMock.mockResolvedValueOnce(status());
    apiLocalMock.mockResolvedValueOnce(status({ enabled: true, registry_client_present: true, stored_enabled: true }));
    render(<StartupSettings isAdmin />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Start automatically/i }));
    expect(await screen.findByRole('dialog', { name: /Confirm Windows autostart change/i })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Admin password'), { target: { value: 'AdminPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/ }));
    await waitFor(() => expect(apiLocalMock).toHaveBeenLastCalledWith('/system/autostart', expect.objectContaining({ method: 'POST' })));
    expect(await screen.findByText(/Autostart: Enabled/)).toBeInTheDocument();
  });

  it('does not render a toggle on a non-Windows backend', async () => {
    apiLocalMock.mockResolvedValue(status({ supported: false, platform: 'linux', enabled: false }));
    render(<StartupSettings isAdmin />);
    expect(await screen.findByText(/only available on Windows/i)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Start automatically/i })).toBeDisabled();
  });
});
