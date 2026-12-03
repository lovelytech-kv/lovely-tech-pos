import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';
import { BackupTab } from './BackupTab';
import type { BackupPointRow } from '../backup/backupStatus';

vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { api } from '../../api/client';
import { toast } from '../../ui/toast';

const apiMock = vi.mocked(api);
const toastMock = vi.mocked(toast);

const HOUR = 3_600_000;
const NOW = Date.now();
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const rows: BackupPointRow[] = [
  {
    backup_id: 'p1', state: 'VERIFIED', filename: 'local-synced.ltbak', sha256: 'a'.repeat(64),
    verified_at: iso(-2 * HOUR), created_at: iso(-2 * HOUR), sync_state: 'SYNCED',
    queue_id: 'q1', upload_status: 'SUCCESS', upload_attempts: 1,
  },
  {
    backup_id: 'p2', state: 'VERIFIED', filename: 'local-abandoned.ltbak', sha256: 'b'.repeat(64),
    verified_at: iso(-3 * HOUR), created_at: iso(-3 * HOUR), sync_state: 'LOCAL_ONLY',
    queue_id: 'q2', upload_status: 'ABANDONED', upload_attempts: 10,
    upload_error: 'Google Drive remote is not configured',
  },
  {
    backup_id: 'p3', state: 'VERIFIED', filename: 'local-only.ltbak', sha256: 'c'.repeat(64),
    verified_at: iso(-4 * HOUR), created_at: iso(-4 * HOUR), sync_state: 'LOCAL_ONLY',
    queue_id: null, upload_status: null,
  },
];

const gdrive = {
  configured: true,
  rclone_installed: true,
  remote: 'gdrive',
  folder: 'Lovely Tech',
  last_upload_success_at: iso(-2 * HOUR),
  last_upload_error: null,
  queue: { pending: 0, in_progress: 0, success: 1, failed: 0, abandoned: 1 },
};

const statusPlus = {
  status: 'VERIFIED',
  last_backup_time: iso(-2 * HOUR),
  backup_schedule: {
    configured: true,
    enabled: true,
    last_backup_success_at: iso(-2 * HOUR),
    gdrive_enabled: true,
    gdrive_configured: true,
    last_upload_success_at: iso(-2 * HOUR),
    queue: gdrive.queue,
  },
};

function mockApi(points: BackupPointRow[] = rows) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/backup/points') return points;
    if (path === '/backup/last-drill') {
      return { status: 'PASS', timestamp: iso(-1 * HOUR), duration_seconds: 6.5, backup_filename: 'local-synced.ltbak' };
    }
    if (path === '/backup/gdrive/status') return { ...gdrive };
    if (path === '/backup/status/plus') return { ...statusPlus };
    if (path.startsWith('/backup/upload/retry/')) {
      return { ok: true, queue_id: 'q2', status: 'PENDING', next_attempt_at: iso(0) };
    }
    if (path.startsWith('/backup/run-drill')) {
      return { ok: true, status: 'PASS', elapsed_seconds: 6.5, log_excerpt: 'DRILL PASS', failure_reason: null };
    }
    throw new Error(`Unexpected API call: ${path}`);
  });
}

function renderTab() {
  return render(
    <ModalProvider>
      <BackupTab onError={vi.fn()} onNavigate={vi.fn()} />
    </ModalProvider>,
  );
}

async function submitPassword(confirmText: string, password = 'AdminPass1!') {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText('Admin password'), {
    target: { value: password },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: confirmText }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi();
});

describe('BackupTab', () => {
  it('shows local and Google Drive status as two independent columns', async () => {
    renderTab();
    expect(await screen.findByText('local-synced.ltbak')).toBeInTheDocument();
    expect(screen.getAllByText('Verified').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('Synced')).toBeInTheDocument();
    expect(screen.getByText('Abandoned')).toBeInTheDocument();
    expect(screen.getByText('Not queued')).toBeInTheDocument();
    expect(screen.getByText('Local Backup')).toBeInTheDocument();
    expect(screen.getAllByText('Google Drive').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('1 FAILED')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry All Abandoned (1)' })).toBeInTheDocument();
    // A local VERIFIED row with no queue must never say it is backed up to Drive.
    const localOnlyRow = screen.getByText('local-only.ltbak').closest('.backup-data-row');
    expect(localOnlyRow).not.toBeNull();
    expect(within(localOnlyRow as HTMLElement).getByText('Not queued')).toBeInTheDocument();
  });

  it('confirms and retries one abandoned Google Drive upload', async () => {
    renderTab();
    await screen.findByText('local-abandoned.ltbak');
    fireEvent.click(screen.getByRole('button', { name: 'Retry Upload' }));

    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/Retry Google Drive upload for local-abandoned.ltbak/)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Retry Upload' }));

    await submitPassword('Retry Upload');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/upload/retry/q2?admin_password='),
        expect.objectContaining({ method: 'POST' }),
      );
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Google Drive upload queued for retry'));
  });

  it('confirms and runs the restore drill from the UI', async () => {
    renderTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByRole('button', { name: /Run Restore Drill/i }));

    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/Your live data is not touched/)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Run Drill' }));

    await submitPassword('Run Drill');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/run-drill?admin_password='),
        expect.objectContaining({ method: 'POST', timeoutMs: 70000 }),
      );
    });
    expect(await screen.findByText('Drill PASSED in 6.5s')).toBeInTheDocument();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Drill PASSED in 6.5s'));
  });

  it('shows a drill FAIL with the actionable reason', async () => {
    const original = apiMock.getMockImplementation();
    expect(original).toBeTruthy();
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/backup/run-drill')) {
        return {
          ok: false, status: 'FAIL', elapsed_seconds: 4.2,
          log_excerpt: 'VALIDATION FAILED:\n - sales: source=2 restored=1',
          failure_reason: 'sales: source=2 restored=1',
        };
      }
      return original!(path, init);
    });
    renderTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByRole('button', { name: /Run Restore Drill/i }));

    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Run Drill' }));
    await submitPassword('Run Drill');

    expect(await screen.findByText('Drill FAILED — sales: source=2 restored=1')).toBeInTheDocument();
  });

  it('offers a fresh backup when the latest verified backup is stale', async () => {
    mockApi(rows.map((row) => ({ ...row, verified_at: iso(-8 * HOUR), created_at: iso(-8 * HOUR) })));
    renderTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByRole('button', { name: /Run Restore Drill/i }));

    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Run Drill' }));

    const freshDialog = await screen.findByRole('dialog');
    expect(within(freshDialog).getByText(/latest verified backup is 8\.0 hours old/i)).toBeInTheDocument();
    fireEvent.click(within(freshDialog).getByRole('button', { name: 'Create Backup & Run' }));

    await submitPassword('Run Drill');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/run-drill?admin_password='),
        expect.objectContaining({ method: 'POST', timeoutMs: 120000 }),
      );
    });
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('create_fresh_backup_before=true'),
      expect.anything(),
    );
  });

  it('runs with the existing backup when the user declines the fresh backup', async () => {
    mockApi(rows.map((row) => ({ ...row, verified_at: iso(-8 * HOUR), created_at: iso(-8 * HOUR) })));
    renderTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByRole('button', { name: /Run Restore Drill/i }));

    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Run Drill' }));

    const freshDialog = await screen.findByRole('dialog');
    fireEvent.click(within(freshDialog).getByRole('button', { name: 'Use Existing Backup' }));

    await submitPassword('Run Drill');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/run-drill?admin_password='),
        expect.objectContaining({ method: 'POST', timeoutMs: 70000 }),
      );
    });
    const drillCall = apiMock.mock.calls.find(([path]) => String(path).includes('/backup/run-drill'));
    expect(String(drillCall?.[0])).not.toContain('create_fresh_backup_before=true');
  });

  it('handles an empty backup list without pretending a backup exists', async () => {
    mockApi([]);
    renderTab();
    expect(await screen.findByText(/No backups yet/)).toBeInTheDocument();
    expect(screen.queryByText('Synced')).not.toBeInTheDocument();
  });
});
