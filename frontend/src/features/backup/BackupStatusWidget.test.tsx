import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BackupStatusWidget } from './BackupStatusWidget';

vi.mock('../../api/client', () => ({ api: vi.fn() }));

import { api } from '../../api/client';

const apiMock = vi.mocked(api);
const HOUR = 3_600_000;
const NOW = Date.now();
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const zeroQueue = { pending: 0, in_progress: 0, success: 0, failed: 0, abandoned: 0 };

function mockStatus(overrides: Record<string, unknown> = {}) {
  apiMock.mockResolvedValue({
    status: 'VERIFIED',
    last_backup_time: iso(-2 * HOUR),
    backup_schedule: {
      configured: true,
      enabled: true,
      auto_enabled: true,
      gdrive_enabled: true,
      gdrive_configured: true,
      last_backup_success_at: iso(-2 * HOUR),
      last_upload_success_at: iso(-1 * HOUR),
      queue: { ...zeroQueue },
      ...overrides,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStatus();
});

describe('BackupStatusWidget', () => {
  it('shows local and Google Drive health as separate rows', async () => {
    render(<BackupStatusWidget isAdmin onNavigate={vi.fn()} />);
    expect(await screen.findByText('Last backup: 2 hr ago')).toBeInTheDocument();
    expect(screen.getByText('Google Drive: Synced 1 hr ago')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manage backups/ })).toBeInTheDocument();
  });

  it('keeps a healthy local backup green when Google Drive has failures', async () => {
    mockStatus({ queue: { ...zeroQueue, abandoned: 2 } });
    render(<BackupStatusWidget isAdmin onNavigate={vi.fn()} />);
    expect(await screen.findByText('Last backup: 2 hr ago')).toBeInTheDocument();
    expect(screen.getByText('Google Drive: 2 failed uploads')).toBeInTheDocument();
    const localRow = screen.getByText('Last backup: 2 hr ago').closest('.backup-status-line');
    expect(localRow).toHaveClass('tone-ok');
    const driveRow = screen.getByText('Google Drive: 2 failed uploads').closest('.backup-status-line');
    expect(driveRow).toHaveClass('tone-warn');
  });

  it('warns when the local backup is 24-48 hours old', async () => {
    mockStatus({ last_backup_success_at: iso(-30 * HOUR) });
    render(<BackupStatusWidget isAdmin onNavigate={vi.fn()} />);
    expect(await screen.findByText('Last backup: 30 hr ago')).toBeInTheDocument();
    expect(screen.getByText(/Backup overdue/)).toBeInTheDocument();
  });

  it('is red when the local backup is over 48 hours old', async () => {
    mockStatus({ last_backup_success_at: iso(-3 * 24 * HOUR) });
    render(<BackupStatusWidget isAdmin onNavigate={vi.fn()} />);
    expect(await screen.findByText('Last backup: 3 days ago')).toBeInTheDocument();
    expect(screen.getByText('Backup overdue — create a backup now.')).toBeInTheDocument();
    expect(screen.getByText('Last backup: 3 days ago').closest('.backup-status-line')).toHaveClass('tone-danger');
  });

  it('uses a neutral state when automatic backup is deliberately disabled', async () => {
    mockStatus({ enabled: false, last_backup_success_at: iso(-3 * 24 * HOUR) });
    render(<BackupStatusWidget isAdmin onNavigate={vi.fn()} />);
    expect(await screen.findByText('Automatic backup disabled')).toBeInTheDocument();
    expect(screen.getByText(/Manual backups only/)).toBeInTheDocument();
    expect(screen.queryByText('Backup overdue — create a backup now.')).not.toBeInTheDocument();
    expect(screen.getByText('Automatic backup disabled').closest('.backup-status-line')).toHaveClass('tone-neutral');
  });

  it('does not show an admin action to a cashier', async () => {
    render(<BackupStatusWidget isAdmin={false} onNavigate={vi.fn()} />);
    expect(await screen.findByText('Last backup: 2 hr ago')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage backups/ })).not.toBeInTheDocument();
  });
});
