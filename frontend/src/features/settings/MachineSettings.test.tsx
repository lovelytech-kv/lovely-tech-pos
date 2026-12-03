import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MachineSettings } from './MachineSettings';

vi.mock('../../api/client', () => ({ api: vi.fn() }));

import { api } from '../../api/client';

const apiMock = vi.mocked(api);

function identity(role: 'SERVER' | 'CLIENT') {
  return {
    machine_role: role,
    machine_name: 'Front Desk',
    server_url: role === 'CLIENT' ? 'http://192.168.1.10:8000' : null,
    registered_at: '2026-01-01T10:00:00Z',
    last_seen_at: null,
    server_shop_uuid: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockResolvedValue(identity('SERVER'));
});

describe('MachineSettings — settings consolidation', () => {
  it('server: shows This Machine and hides Server Discovery', async () => {
    render(<MachineSettings isAdmin onConfigureServer={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'This Machine' })).toBeInTheDocument();
    expect(screen.queryByText('Server Discovery')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Configure server manually/i })).not.toBeInTheDocument();
  });

  it('client: shows both sections and the manual override for an admin', async () => {
    apiMock.mockResolvedValue(identity('CLIENT'));
    const onConfigure = vi.fn();
    render(<MachineSettings isAdmin onConfigureServer={onConfigure} />);
    expect(await screen.findByRole('heading', { name: 'This Machine' })).toBeInTheDocument();
    expect(screen.getByText('Server Discovery')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Configure server manually/i }));
    expect(onConfigure).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.settings-section-divider')).not.toBeNull();
  });

  it('client cashier: both sections are read-only', async () => {
    apiMock.mockResolvedValue(identity('CLIENT'));
    render(<MachineSettings isAdmin={false} onConfigureServer={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'This Machine' })).toBeInTheDocument();
    expect(screen.getByText('Server Discovery')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Configure server manually/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask an administrator to configure or rediscover/i)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeDisabled();
  });
});
