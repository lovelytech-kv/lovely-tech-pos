import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { setBackupSettingsDirty } from './dirtyGuard';
import {
  formatZonedDateTime,
  nextScheduledRunLabel,
  relativeTime,
  timezoneLabel,
  type BackupScheduleOut,
  type GDriveStatusOut,
} from './backupStatus';

type FormState = {
  enabled: boolean;
  schedule_time: string;
  gdrive_enabled: boolean;
  gdrive_remote: string;
  gdrive_folder: string;
};

type TestState =
  | { state: 'idle' }
  | { state: 'ok'; remote: string; message: string }
  | { state: 'fail'; remote: string; message: string };

type Saving = 'gdrive' | 'schedule' | null;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REMOTE_RE = /^[A-Za-z0-9._-]{1,64}$/;

function fromSchedule(config: BackupScheduleOut): FormState {
  return {
    enabled: !!config.enabled,
    schedule_time: config.schedule_time || '23:00',
    gdrive_enabled: !!config.gdrive_enabled,
    gdrive_remote: config.gdrive_remote || 'gdrive',
    gdrive_folder: config.gdrive_folder || 'Lovely Tech',
  };
}

function validateTime(value: string): string | null {
  if (!TIME_RE.test(value.trim())) return 'Enter the time as HH:MM (24-hour, 00:00–23:59).';
  return null;
}

function validateRemote(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Remote name is required.';
  if (!REMOTE_RE.test(trimmed)) {
    return 'Use only letters, digits, dot, dash and underscore (max 64 characters).';
  }
  return null;
}

function validateFolder(value: string): string | null {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return 'Folder name is required.';
  if (trimmed.length > 128) return 'Folder name is too long (max 128 characters).';
  if (trimmed.split('/').some((part) => part === '.' || part === '..')) {
    return 'Folder name must not contain "." or ".." segments.';
  }
  return null;
}

export function BackupSettings() {
  const modal = useModal();
  const [schedule, setSchedule] = useState<BackupScheduleOut | null>(null);
  const [gdriveStatus, setGdriveStatus] = useState<GDriveStatusOut | null>(null);
  const [form, setForm] = useState<FormState>({
    enabled: false,
    schedule_time: '23:00',
    gdrive_enabled: false,
    gdrive_remote: 'gdrive',
    gdrive_folder: 'Lovely Tech',
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState<Saving>(null);
  const [testing, setTesting] = useState(false);
  const [testState, setTestState] = useState<TestState>({ state: 'idle' });
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showAccountHelp, setShowAccountHelp] = useState(false);
  const [commandCopied, setCommandCopied] = useState(false);

  const dirty = !!schedule && (
    form.enabled !== schedule.enabled ||
    form.schedule_time !== schedule.schedule_time ||
    form.gdrive_enabled !== schedule.gdrive_enabled ||
    form.gdrive_remote.trim() !== schedule.gdrive_remote ||
    form.gdrive_folder.trim() !== schedule.gdrive_folder
  );

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    setBackupSettingsDirty(dirty);
    return () => setBackupSettingsDirty(false);
  }, [dirty]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const [config, gdrive] = await Promise.all([
        api<BackupScheduleOut>('/backup/schedule'),
        api<GDriveStatusOut>('/backup/gdrive/status'),
      ]);
      setSchedule(config);
      setForm(fromSchedule(config));
      setGdriveStatus(gdrive);
      if (gdrive.last_upload_error && gdrive.configured) {
        setTestState({
          state: 'fail',
          remote: gdrive.remote || config.gdrive_remote,
          message: gdrive.last_upload_error,
        });
      } else {
        setTestState({ state: 'idle' });
      }
    } catch (exc) {
      setLoadError((exc as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: '' }));
    setError('');
  }

  const remoteChanged = !!schedule && form.gdrive_remote.trim() !== schedule.gdrive_remote;

  async function testConnection() {
    if (testing || saving) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to test the Google Drive connection.',
      placeholder: 'Admin password',
      confirmText: 'Test Connection',
      type: 'password',
    });
    if (!password) return;
    setTesting(true);
    setError('');
    try {
      const result = await api<{ ok: boolean; error?: string | null; remote: string }>(
        `/backup/gdrive/test-connection?admin_password=${encodeURIComponent(password)}`,
        { method: 'POST', timeoutMs: 30000 },
      );
      const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      if (result.ok) {
        setTestState({
          state: 'ok',
          remote: result.remote,
          message: `Connected successfully at ${at}`,
        });
        toast.success('Google Drive connection OK');
      } else {
        // Show the backend's friendly message verbatim; never wrap it.
        setTestState({
          state: 'fail',
          remote: result.remote,
          message: result.error || 'Google Drive connection failed.',
        });
      }
    } catch (exc) {
      setTestState({ state: 'fail', remote: form.gdrive_remote.trim(), message: (exc as Error).message });
    } finally {
      setTesting(false);
    }
  }

  async function save(part: 'gdrive' | 'schedule') {
    if (saving) return;
    const errors: Record<string, string> = {};
    if (part === 'schedule') {
      const timeError = validateTime(form.schedule_time);
      if (timeError) errors.schedule_time = timeError;
    }
    if (part === 'gdrive') {
      const remoteError = validateRemote(form.gdrive_remote);
      if (remoteError) errors.gdrive_remote = remoteError;
      const folderError = validateFolder(form.gdrive_folder);
      if (folderError) errors.gdrive_folder = folderError;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setError('Please fix the highlighted field(s) before saving.');
      return;
    }
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to save backup settings.',
      placeholder: 'Admin password',
      confirmText: 'Save',
      type: 'password',
    });
    if (!password) return;

    const payload: Record<string, unknown> =
      part === 'gdrive'
        ? {
            gdrive_enabled: form.gdrive_enabled,
            gdrive_remote: form.gdrive_remote.trim(),
            gdrive_folder: form.gdrive_folder.trim(),
            admin_password: password,
          }
        : {
            enabled: form.enabled,
            schedule_time: form.schedule_time.trim(),
            timezone: schedule?.timezone || 'Asia/Colombo',
            admin_password: password,
          };

    setSaving(part);
    setError('');
    try {
      const updated = await api<BackupScheduleOut>('/backup/schedule', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setSchedule(updated);
      const nextForm = fromSchedule(updated);
      // Only replace the fields this save sent. An unsaved edit in the other
      // section must survive a partial save.
      setForm((current) => (part === 'gdrive'
        ? {
            ...current,
            gdrive_enabled: nextForm.gdrive_enabled,
            gdrive_remote: nextForm.gdrive_remote,
            gdrive_folder: nextForm.gdrive_folder,
          }
        : {
            ...current,
            enabled: nextForm.enabled,
            schedule_time: nextForm.schedule_time,
          }));
      if (part === 'gdrive') {
        if (testState.state !== 'idle' && testState.remote !== updated.gdrive_remote) {
          setTestState({ state: 'idle' });
        }
        toast.success('Google Drive settings saved');
      } else {
        toast.success('Backup schedule saved');
      }
      // Refresh the server-derived status (queue counts / last upload).
      try {
        setGdriveStatus(await api<GDriveStatusOut>('/backup/gdrive/status'));
      } catch {
        // Saving succeeded; a status refresh failure must not show a save error.
      }
    } catch (exc) {
      setError((exc as Error).message);
    } finally {
      setSaving(null);
    }
  }

  const connection = (() => {
    if (testing) return { tone: 'neutral', icon: 'clock' as const, title: 'Testing connection…', detail: 'Contacting Google Drive through rclone.' };
    if (testState.state === 'ok' && (!schedule || testState.remote === schedule.gdrive_remote)) {
      return { tone: 'ok', icon: 'success-check' as const, title: 'Connected', detail: testState.message };
    }
    if (testState.state === 'fail') {
      return { tone: 'warn', icon: 'warning-triangle' as const, title: 'Connection failed', detail: testState.message };
    }
    if (gdriveStatus && !gdriveStatus.rclone_installed) {
      return { tone: 'neutral', icon: 'ban' as const, title: 'Not connected', detail: 'rclone is not installed on this machine. See the setup guide.' };
    }
    if (gdriveStatus && !gdriveStatus.configured) {
      return { tone: 'neutral', icon: 'ban' as const, title: 'Not connected', detail: 'Google Drive is not enabled and saved yet.' };
    }
    return { tone: 'neutral', icon: 'cloud' as const, title: 'Not tested', detail: 'Press Test Connection to verify the saved remote.' };
  })();

  const reconnectRemote = (form.gdrive_remote || 'gdrive').trim().replace(/:$/, '') || 'gdrive';
  const reconnectCommand = `rclone config reconnect ${reconnectRemote}:`;
  const accountStepsSinhala = [
    'POS server එකේ Terminal (PowerShell) විවෘත කරන්න.',
    `පහත command එක ධාවනය කරන්න: ${reconnectCommand}`,
    'විවෘත වන browser එකේ නව Google account එකෙන් sign in වී Allow කරන්න.',
    'Terminal එකට නැවත පැමිණ rclone විසින් නව token එක save කළ බව තහවුරු කරන්න.',
    'මෙම Settings page එකට නැවත පැමිණ Test Connection ඔබන්න.',
  ];
  const accountStepsEnglish = [
    'Open a terminal (PowerShell) on the POS server.',
    `Run: ${reconnectCommand}`,
    'In the browser window, sign in with the Google account you want to use and click Allow.',
    'Return to the terminal and confirm rclone saved the new token.',
    'Come back to this Settings page and click Test Connection.',
  ];

  async function copyReconnectCommand() {
    try {
      await navigator.clipboard.writeText(reconnectCommand);
      setCommandCopied(true);
      window.setTimeout(() => setCommandCopied(false), 2000);
      toast.success('Reconnect command copied');
    } catch {
      toast.error('Could not copy the command — select it and copy manually.');
    }
  }

  return (
    <div className="glass-panel settings-card backup-settings-card">
      <div className="settings-card-title">
        <div>
          <h3>Automatic backup &amp; Google Drive</h3>
          <p className="muted">Nightly local backups and an optional off-site copy. Only an Admin can change these settings.</p>
        </div>
        <span className="settings-symbol"><Icon name="database-upload" size={20} /></span>
      </div>

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={load}>Retry</button>
        </div>
      )}
      {loading && !schedule && (
        <p className="muted"><span className="spinner" /> Loading backup settings…</p>
      )}
      {error && <div className="error-banner" role="alert"><span>{error}</span></div>}

      {schedule && (
        <>
          <section className="backup-settings-section" aria-label="Google Drive connection">
            <div className="backup-settings-heading">
              <h4><Icon name="cloud" size={16} /> Google Drive connection</h4>
              <span className={`backup-connection-state tone-${connection.tone}`}>
                <Icon name={connection.icon} size={16} />
                <span>
                  <b>{connection.title}</b>
                  <small>{connection.detail}</small>
                </span>
              </span>
            </div>

            <label className="toggle-row backup-toggle">
              <span>
                <b>Upload backups to Google Drive</b>
                <small>Keep an encrypted off-site copy. Local backups are always kept.</small>
              </span>
              <input
                type="checkbox"
                checked={form.gdrive_enabled}
                onChange={(event) => update('gdrive_enabled', event.target.checked)}
              />
              <i />
            </label>

            <div className="backup-field-grid">
              <label>
                <span>Remote name</span>
                <input
                  value={form.gdrive_remote}
                  onChange={(event) => update('gdrive_remote', event.target.value)}
                  placeholder="gdrive"
                  autoComplete="off"
                  aria-invalid={!!fieldErrors.gdrive_remote}
                />
                {fieldErrors.gdrive_remote && <small className="backup-field-error">{fieldErrors.gdrive_remote}</small>}
              </label>
              <label>
                <span>Folder name</span>
                <input
                  value={form.gdrive_folder}
                  onChange={(event) => update('gdrive_folder', event.target.value)}
                  placeholder="Lovely Tech"
                  autoComplete="off"
                  aria-invalid={!!fieldErrors.gdrive_folder}
                />
                {fieldErrors.gdrive_folder && <small className="backup-field-error">{fieldErrors.gdrive_folder}</small>}
              </label>
            </div>

            {remoteChanged && (
              <p className="backup-hint">Save the new remote name before testing it.</p>
            )}
            {gdriveStatus?.last_upload_success_at && (
              <p className="muted backup-hint">
                Last successful upload: {formatZonedDateTime(gdriveStatus.last_upload_success_at, schedule.timezone)}
                {' '}({relativeTime(gdriveStatus.last_upload_success_at)})
              </p>
            )}

            <div className="button-row backup-settings-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={testing || !!saving || remoteChanged || !form.gdrive_remote.trim()}
                onClick={testConnection}
              >
                {testing ? <><span className="spinner" /> Testing…</> : <><Icon name="refresh" size={15} /> Test Connection</>}
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!!saving || testing}
                onClick={() => save('gdrive')}
              >
                {saving === 'gdrive' ? 'Saving…' : 'Save Google Drive'}
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => window.open('/docs/gdrive-setup.md', '_blank', 'noopener,noreferrer')}
              >
                <Icon name="external-link" size={14} /> Setup guide
              </button>
            </div>
            <p className="muted backup-hint">Guide file: docs/gdrive-setup.md</p>
            <button
              type="button"
              className="btn-ghost btn-sm backup-account-link"
              onClick={() => setShowAccountHelp(true)}
            >
              <Icon name="key" size={14} /> Change Google Drive Account
            </button>
          </section>

          <section className="backup-settings-section" aria-label="Backup schedule">
            <div className="backup-settings-heading">
              <h4><Icon name="clock" size={16} /> Backup schedule</h4>
              <span className="muted">24-hour shop-local time</span>
            </div>

            <label className="toggle-row backup-toggle">
              <span>
                <b>Enable automatic backup</b>
                <small>Runs every night at the selected time while the POS server is on.</small>
              </span>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => update('enabled', event.target.checked)}
              />
              <i />
            </label>

            <div className="backup-field-grid">
              <label>
                <span>Backup time (HH:MM)</span>
                <input
                  value={form.schedule_time}
                  onChange={(event) => update('schedule_time', event.target.value)}
                  placeholder="23:00"
                  inputMode="numeric"
                  maxLength={5}
                  autoComplete="off"
                  aria-label="Backup time, 24-hour HH:MM"
                  aria-invalid={!!fieldErrors.schedule_time}
                />
                {fieldErrors.schedule_time && <small className="backup-field-error">{fieldErrors.schedule_time}</small>}
              </label>
              <div className="backup-readonly">
                <span>Timezone</span>
                <b>{timezoneLabel(schedule.timezone)}</b>
              </div>
            </div>

            <div className="backup-last-run" aria-label="Backup schedule history">
              <div>
                <small>Last successful backup</small>
                <b>{schedule.last_backup_success_at
                  ? `${formatZonedDateTime(schedule.last_backup_success_at, schedule.timezone)} (${relativeTime(schedule.last_backup_success_at)})`
                  : 'Never'}</b>
              </div>
              <div>
                <small>Last scheduled slot covered</small>
                <b>{schedule.last_scheduled_slot_at
                  ? formatZonedDateTime(schedule.last_scheduled_slot_at, schedule.timezone)
                  : 'None yet'}</b>
              </div>
              <div>
                <small>Next scheduled run</small>
                <b>{form.enabled
                  ? nextScheduledRunLabel(form.schedule_time, schedule.timezone)
                  : 'Automatic backup is off'}</b>
              </div>
            </div>

            <div className="button-row backup-settings-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={!!saving || testing}
                onClick={() => save('schedule')}
              >
                {saving === 'schedule' ? 'Saving…' : 'Save Backup Schedule'}
              </button>
              {dirty && <span className="backup-unsaved">Unsaved changes</span>}
            </div>
          </section>
        </>
      )}

      {showAccountHelp && (
        <div
          className="backup-account-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="backup-account-title"
          onClick={() => setShowAccountHelp(false)}
        >
          <div className="backup-account-modal" onClick={(event) => event.stopPropagation()}>
            <div className="backup-account-modal-head">
              <div>
                <h3 id="backup-account-title">Change Google Drive Account</h3>
                <p className="muted">
                  This changes which Google account receives the off-site backups. Your local backups are not affected.
                  The POS does not run these commands for you — an administrator must complete them on the server.
                </p>
              </div>
              <button type="button" className="btn-ghost btn-sm" aria-label="Close account help" onClick={() => setShowAccountHelp(false)}>
                <Icon name="close-x" size={16} />
              </button>
            </div>

            <div className="backup-account-command">
              <code>{reconnectCommand}</code>
              <button type="button" className="btn-secondary btn-sm" onClick={copyReconnectCommand}>
                <Icon name="copy" size={14} /> {commandCopied ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div className="backup-account-section">
              <h4><Icon name="key" size={14} /> සිංහල</h4>
              <ol>
                {accountStepsSinhala.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </div>

            <div className="backup-account-section">
              <h4><Icon name="key" size={14} /> English</h4>
              <ol>
                {accountStepsEnglish.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </div>

            <p className="backup-account-reminder">
              After reconnect, click <b>Test Connection</b> below. The next scheduled backup will upload to the new account;
              existing files remain in the old account until you remove them there.
            </p>

            <div className="backup-account-modal-actions">
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => window.open('/docs/gdrive-setup.md#account-change', '_blank', 'noopener,noreferrer')}
              >
                <Icon name="external-link" size={14} /> Open setup guide
              </button>
              <button type="button" className="btn-primary" onClick={() => setShowAccountHelp(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
