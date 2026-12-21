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

function renderAdminTab() {
  return render(
    <ModalProvider>
      <BackupTab isAdmin onError={vi.fn()} onNavigate={vi.fn()} />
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

  it('hides destructive backup management from non-admins', async () => {
    renderTab();
    await screen.findByText('local-synced.ltbak');
    expect(screen.queryByText('Cleanup Old Backups')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete$/ })).not.toBeInTheDocument();
  });

  it('warns before deleting the latest backup and confirms it explicitly', async () => {
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/backup/points/p1') && init?.method === 'DELETE') {
        return {
          ok: true, backup_id: 'p1', filename: 'local-synced.ltbak',
          local_deleted: true, remote_attempted: true, remote_deleted: true, remote_error: null,
        };
      }
      return original(path, init);
    });
    renderAdminTab();
    const row = (await screen.findByText('local-synced.ltbak')).closest('.backup-data-row') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));

    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/removes the local file AND the Google Drive copy/i)).toBeInTheDocument();
    expect(within(confirmDialog).getByText(/This is your latest backup/i)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete Backup' }));

    await submitPassword('Delete Backup');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/backup\/points\/p1\?admin_password=.*&confirm_latest=true/),
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Backup deleted (local + remote)'));
  });

  it('deletes a non-latest backup and reports a failed remote cleanup honestly', async () => {
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/backup/points/p3') && init?.method === 'DELETE') {
        return {
          ok: true, backup_id: 'p3', filename: 'local-only.ltbak',
          local_deleted: true, remote_attempted: true, remote_deleted: false,
          remote_error: 'Google Drive delete timed out; the remote copy may still exist',
        };
      }
      return original(path, init);
    });
    renderAdminTab();
    const row = (await screen.findByText('local-only.ltbak')).closest('.backup-data-row') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));

    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).queryByText(/This is your latest backup/i)).not.toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete Backup' }));
    await submitPassword('Delete Backup');

    await waitFor(() => {
      const call = apiMock.mock.calls.find(([path]) => String(path).startsWith('/backup/points/p3'));
      expect(String(call?.[0])).not.toContain('confirm_latest=true');
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
      'Backup deleted (local only — remote cleanup failed)',
    ));
  });

  it('shows the specific backend reason when a delete is refused', async () => {
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/backup/points/p2') && init?.method === 'DELETE') {
        throw new Error('Backup is currently uploading; wait for the upload to finish or fail, then retry');
      }
      return original(path, init);
    });
    renderAdminTab();
    const row = (await screen.findByText('local-abandoned.ltbak')).closest('.backup-data-row') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete Backup' }));
    await submitPassword('Delete Backup');

    expect(await screen.findByText(/Backup is currently uploading/)).toBeInTheDocument();
  });

  it('validates the cleanup age before calling the preview endpoint', async () => {
    mockApi();
    renderAdminTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByText('Cleanup Old Backups'));
    const days = screen.getByLabelText('Delete backups older than days');
    fireEvent.change(days, { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));

    expect(await screen.findByText(/between 7 and 365/)).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalledWith('/backup/cleanup/preview', expect.anything());
  });

  it('previews and deletes old backups across multiple server batches', async () => {
    const preview = {
      candidates: [
        { backup_id: 'old-1', filename: 'old-1.ltbak', created_at: iso(-40 * 24 * HOUR), size_bytes: 1024 * 1024, remote_queued: true },
        { backup_id: 'old-2', filename: 'old-2.ltbak', created_at: iso(-30 * 24 * HOUR), size_bytes: 1024 * 1024, remote_queued: false },
        { backup_id: 'old-3', filename: 'old-3.ltbak', created_at: iso(-20 * 24 * HOUR), size_bytes: 1024 * 1024, remote_queued: true },
      ],
      count: 3,
      total_size_bytes: 3 * 1024 * 1024,
      will_keep_latest_verified: true,
    };
    let executeCalls = 0;
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/backup/cleanup/preview') return preview;
      if (path === '/backup/cleanup/execute') {
        executeCalls += 1;
        return executeCalls === 1
          ? { deleted_count: 2, failed: [], remote_deleted_count: 2, local_deleted_count: 2, more_remaining: 1 }
          : { deleted_count: 1, failed: [], remote_deleted_count: 0, local_deleted_count: 1, more_remaining: 0 };
      }
      return original(path, init);
    });

    renderAdminTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByText('Cleanup Old Backups'));
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    expect(await screen.findByText('old-1.ltbak')).toBeInTheDocument();
    expect(screen.getByText(/latest verified backup will be kept/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Delete 3 backups/ }));
    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/older than 30 days/i)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete 3 Backups' }));
    await submitPassword('Delete Backups');

    await waitFor(() => expect(executeCalls).toBe(2));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('3 backups deleted, 0 failed'));
    const executeCall = apiMock.mock.calls.find(([path]) => path === '/backup/cleanup/execute');
    const body = JSON.parse(String((executeCall?.[1] as RequestInit).body));
    expect(body).toMatchObject({ older_than_days: 30, keep_latest_verified: true, admin_password: 'AdminPass1!' });
  });

  it('copies a verified backup to Google Drive folder on Sync Google Drive click', async () => {
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/backup/gdrive/status') {
        return { ...gdrive, sync_mode: 'folder', local_path: 'G:\\My Drive\\LovelyTechPOS Backups' };
      }
      if (path === '/backup/sync/p3' && init?.method === 'POST') {
        return { backup_id: 'p3', sync_state: 'SYNCED', remote_path: 'G:\\My Drive\\LovelyTechPOS Backups\\local-only.ltbak' };
      }
      return original(path, init);
    });
    renderAdminTab();
    const row = (await screen.findByText('local-only.ltbak')).closest('.backup-data-row') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Sync Google Drive' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/backup/sync/p3',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        'Backup copied to Google Drive (G:\\My Drive\\LovelyTechPOS Backups\\local-only.ltbak).',
      ),
    );
  });

  it('shows Backup Now to Google Drive button for admins and runs /backup/run-now', async () => {
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/backup/gdrive/status') {
        return { ...gdrive, sync_mode: 'folder', local_path: 'G:\\My Drive\\LovelyTechPOS Backups' };
      }
      if (path.startsWith('/backup/run-now') && init?.method === 'POST') {
        return {
          backup_id: 'new-1',
          filename: 'manual-20261221.ltbak',
          state: 'VERIFIED',
          remote_path: 'G:\\My Drive\\LovelyTechPOS Backups\\manual-20261221.ltbak',
          upload_ok: true,
        };
      }
      return original(path, init);
    });
    renderAdminTab();
    await screen.findByText('local-synced.ltbak');
    fireEvent.click(screen.getByRole('button', { name: /Backup Now to Google Drive/i }));
    await submitPassword('Backup Now');
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/run-now?admin_password='),
        expect.objectContaining({ method: 'POST', skipAuthLogout: true }),
      ),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        'Backup verified and copied to Google Drive (manual-20261221.ltbak).',
      ),
    );
  });
});
