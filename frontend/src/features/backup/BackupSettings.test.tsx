import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';
import { BackupSettings } from './BackupSettings';
import { isBackupSettingsDirty, setBackupSettingsDirty } from './dirtyGuard';
import type { BackupScheduleOut, GDriveStatusOut } from './backupStatus';

vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { api } from '../../api/client';
import { toast } from '../../ui/toast';

const apiMock = vi.mocked(api);
const toastMock = vi.mocked(toast);

const schedule: BackupScheduleOut = {
  id: 'schedule-1',
  branch_id: 'branch-1',
  enabled: false,
  schedule_time: '23:00',
  schedule_frequency: 'daily',
  schedule_day_of_week: null,
  timezone: 'Asia/Colombo',
  gdrive_enabled: false,
  gdrive_sync_mode: 'folder',
  gdrive_local_path: null,
  gdrive_retention_count: null,
  gdrive_remote: 'gdrive',
  gdrive_folder: 'Lovely Tech',
  last_backup_success_at: null,
  last_scheduled_slot_at: null,
};

const gdrive: GDriveStatusOut = {
  configured: false,
  rclone_installed: false,
  sync_mode: 'folder',
  local_path: null,
  retention_count: null,
  suggested_paths: ['G:\\My Drive\\LovelyTechPOS Backups'],
  remote: 'gdrive',
  folder: 'Lovely Tech',
  last_upload_success_at: null,
  last_upload_error: null,
  queue: { pending: 0, in_progress: 0, success: 0, failed: 0, abandoned: 0 },
};

function mockApi() {
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === '/backup/schedule' && !options?.method) return { ...schedule };
    if (path === '/backup/gdrive/status') return { ...gdrive };
    if (path === '/backup/schedule' && options?.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      return { ...schedule, ...body };
    }
    if (path === '/backup/gdrive/test-folder' && options?.method === 'POST') {
      const body = JSON.parse(String(options.body));
      return { ok: true, path: body.path, error: null };
    }
    if (path.startsWith('/backup/gdrive/disconnect') && options?.method === 'POST') {
      return { ...schedule, gdrive_enabled: false, gdrive_local_path: null };
    }
    throw new Error(`Unexpected API call: ${path}`);
  });
}

function renderSettings() {
  return render(
    <ModalProvider>
      <BackupSettings />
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
  setBackupSettingsDirty(false);
  mockApi();
});

afterEach(() => {
  setBackupSettingsDirty(false);
});

describe('BackupSettings (Google Drive folder sync + schedule)', () => {
  it('shows Not configured and guided 3-step setup with Google Drive download link', async () => {
    renderSettings();
    expect(await screen.findByText('Google Drive Backup & Schedule')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText(/Download Google Drive for desktop/i)).toHaveAttribute(
      'href',
      'https://www.google.com/drive/download/',
    );
    expect(screen.getByText(/Easy 3-step setup/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use G:\\My Drive\\LovelyTechPOS Backups/i })).toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
  });

  it('tests the Drive folder path and displays writable status', async () => {
    renderSettings();
    const input = await screen.findByLabelText('Google Drive folder path');
    fireEvent.change(input, { target: { value: 'G:\\My Drive\\LovelyTechPOS Backups' } });
    fireEvent.click(screen.getByRole('button', { name: /Test folder/i }));

    await waitFor(() => expect(screen.getByText('Folder ready')).toBeInTheDocument());
    expect(apiMock).toHaveBeenCalledWith(
      '/backup/gdrive/test-folder',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(toastMock.success).toHaveBeenCalledWith('Google Drive folder verified');
  });

  it('shows actionable error when Test folder fails', async () => {
    const msg = "Drive 'G:\\' is not available. Make sure Google Drive for desktop is running and signed in.";
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/backup/schedule' && !options?.method) return { ...schedule };
      if (path === '/backup/gdrive/status') return { ...gdrive };
      if (path === '/backup/gdrive/test-folder') return { ok: false, path: 'G:\\My Drive\\Backups', error: msg };
      throw new Error(`Unexpected API call: ${path}`);
    });
    renderSettings();
    const input = await screen.findByLabelText('Google Drive folder path');
    fireEvent.change(input, { target: { value: 'G:\\My Drive\\Backups' } });
    fireEvent.click(screen.getByRole('button', { name: /Test folder/i }));
    expect(await screen.findByText('Folder error')).toBeInTheDocument();
    expect(screen.getByText(msg)).toBeInTheDocument();
  });

  it('saves Google Drive folder sync with optional retention and admin re-auth', async () => {
    renderSettings();
    const input = await screen.findByLabelText('Google Drive folder path');
    fireEvent.change(input, { target: { value: 'G:\\My Drive\\LovelyTechPOS Backups' } });
    const retention = screen.getByLabelText('Keep last N Drive copies');
    fireEvent.change(retention, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Drive' }));
    await submitPassword('Save');

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        '/backup/schedule',
        expect.objectContaining({ method: 'PUT', skipAuthLogout: true }),
      );
    });
    const putCall = apiMock.mock.calls.find(
      ([path, options]) => path === '/backup/schedule' && (options as RequestInit)?.method === 'PUT',
    );
    const body = JSON.parse(String((putCall?.[1] as RequestInit).body));
    expect(body).toMatchObject({
      gdrive_enabled: true,
      gdrive_sync_mode: 'folder',
      gdrive_local_path: 'G:\\My Drive\\LovelyTechPOS Backups',
      gdrive_retention_count: 10,
      admin_password: 'AdminPass1!',
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Google Drive backup folder saved'));
  });

  it('disconnects Google Drive without claiming files are deleted', async () => {
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/backup/schedule' && !options?.method) {
        return { ...schedule, gdrive_enabled: true, gdrive_local_path: 'G:\\My Drive\\LovelyTechPOS Backups' };
      }
      if (path === '/backup/gdrive/status') {
        return { ...gdrive, configured: true, local_path: 'G:\\My Drive\\LovelyTechPOS Backups' };
      }
      if (path.startsWith('/backup/gdrive/disconnect') && options?.method === 'POST') {
        return { ...schedule, gdrive_enabled: false, gdrive_local_path: null };
      }
      throw new Error(`Unexpected API call: ${path}`);
    });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText(/does NOT delete any backup files/i)).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Disconnect' }));
    await submitPassword('Disconnect');

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/backup/gdrive/disconnect?admin_password='),
        expect.objectContaining({ method: 'POST', skipAuthLogout: true }),
      ),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Google Drive disconnected. Existing files were kept.'),
    );
  });

  it('rejects an invalid 24-hour time before asking for a password', async () => {
    renderSettings();
    const timeInput = await screen.findByLabelText(/Backup time/i);
    fireEvent.change(timeInput, { target: { value: '25:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Backup Schedule' }));
    expect(await screen.findByText(/Enter the time as HH:MM/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalledWith('/backup/schedule', expect.objectContaining({ method: 'PUT' }));
  });

  it('saves a weekly schedule with day of week and admin re-auth', async () => {
    renderSettings();
    const toggle = await screen.findByRole('checkbox', { name: /Enable automatic backup/i });
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Backup frequency'), { target: { value: 'weekly' } });
    fireEvent.change(screen.getByLabelText('Backup day of week'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(/Backup time/i), { target: { value: '22:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Backup Schedule' }));
    await submitPassword('Save');

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        '/backup/schedule',
        expect.objectContaining({ method: 'PUT' }),
      );
    });
    const putCall = apiMock.mock.calls.find(
      ([path, options]) => path === '/backup/schedule' && (options as RequestInit)?.method === 'PUT',
    );
    const body = JSON.parse(String((putCall?.[1] as RequestInit).body));
    expect(body).toMatchObject({
      enabled: true,
      schedule_time: '22:30',
      schedule_frequency: 'weekly',
      schedule_day_of_week: 4,
      timezone: 'Asia/Colombo',
      admin_password: 'AdminPass1!',
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Backup schedule saved'));
  });

  it('flags unsaved changes and clears the guard on unmount', async () => {
    const view = renderSettings();
    const timeInput = await screen.findByLabelText(/Backup time/i);
    fireEvent.change(timeInput, { target: { value: '21:45' } });
    await waitFor(() => expect(isBackupSettingsDirty()).toBe(true));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    view.unmount();
    expect(isBackupSettingsDirty()).toBe(false);
  });
});
