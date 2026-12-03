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
  timezone: 'Asia/Colombo',
  gdrive_enabled: false,
  gdrive_remote: 'gdrive',
  gdrive_folder: 'Lovely Tech',
  last_backup_success_at: null,
  last_scheduled_slot_at: null,
};

const gdrive: GDriveStatusOut = {
  configured: false,
  rclone_installed: true,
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
    if (path.startsWith('/backup/gdrive/test-connection')) {
      return { ok: true, error: null, remote: 'gdrive' };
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

describe('BackupSettings', () => {
  it('never claims Google Drive is connected before a successful test', async () => {
    renderSettings();
    expect(await screen.findByText('Automatic backup & Google Drive')).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText('Sri Lanka Time (Asia/Colombo)')).toBeInTheDocument();
    expect(screen.getByText('Automatic backup is off')).toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
  });

  it('shows Testing… and then the real connected result', async () => {
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/backup/schedule' && !options?.method) return { ...schedule, gdrive_enabled: true };
      if (path === '/backup/gdrive/status') return { ...gdrive, configured: true };
      if (path.startsWith('/backup/gdrive/test-connection')) {
        return { ok: true, error: null, remote: 'gdrive' };
      }
      throw new Error(`Unexpected API call: ${path}`);
    });
    renderSettings();
    await screen.findByText('Not tested');
    fireEvent.click(screen.getByRole('button', { name: /Test Connection/i }));
    await submitPassword('Test Connection');
    await waitFor(() => expect(screen.getByText('Connected')).toBeInTheDocument());
    expect(screen.getByText(/Connected successfully at/)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/backup/gdrive/test-connection?admin_password='),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('shows the backend friendly error verbatim when the test fails', async () => {
    const friendly = "Google Drive remote 'gdrive' is not configured. Run 'rclone config' on this machine and create it first.";
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/backup/schedule' && !options?.method) return { ...schedule, gdrive_enabled: true };
      if (path === '/backup/gdrive/status') return { ...gdrive, configured: true };
      if (path.startsWith('/backup/gdrive/test-connection')) {
        return { ok: false, error: friendly, remote: 'gdrive' };
      }
      throw new Error(`Unexpected API call: ${path}`);
    });
    renderSettings();
    await screen.findByText('Not tested');
    fireEvent.click(screen.getByRole('button', { name: /Test Connection/i }));
    await submitPassword('Test Connection');
    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByText(friendly)).toBeInTheDocument();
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

  it('saves the schedule with admin re-auth and reports success', async () => {
    renderSettings();
    const toggle = await screen.findByRole('checkbox', { name: /Enable automatic backup/i });
    fireEvent.click(toggle);
    const timeInput = screen.getByLabelText(/Backup time/i);
    fireEvent.change(timeInput, { target: { value: '22:30' } });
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

  it('opens bilingual account-change instructions without running anything', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: /Change Google Drive Account/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Change Google Drive Account')).toBeInTheDocument();
    expect(within(dialog).getByText('rclone config reconnect gdrive:')).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: /සිංහල/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: /English/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/After reconnect, click/i)).toBeInTheDocument();
    // No API call: the operator runs the command in their own terminal.
    expect(apiMock).not.toHaveBeenCalledWith(
      expect.stringContaining('reconnect'),
      expect.anything(),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
