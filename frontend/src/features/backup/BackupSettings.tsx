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
  schedule_frequency: 'daily' | 'weekly';
  schedule_day_of_week: number;
  gdrive_enabled: boolean;
  gdrive_sync_mode: 'folder' | 'rclone';
  gdrive_local_path: string;
  gdrive_retention_count: string;
  gdrive_remote: string;
  gdrive_folder: string;
};

type TestState =
  | { state: 'idle' }
  | { state: 'ok'; target: string; message: string }
  | { state: 'fail'; target: string; message: string };

type Saving = 'gdrive' | 'schedule' | 'disconnect' | null;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REMOTE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const GDRIVE_DOWNLOAD_URL = 'https://www.google.com/drive/download/';

const WEEKDAYS = [
  { value: 0, label: 'Monday' },
  { value: 1, label: 'Tuesday' },
  { value: 2, label: 'Wednesday' },
  { value: 3, label: 'Thursday' },
  { value: 4, label: 'Friday' },
  { value: 5, label: 'Saturday' },
  { value: 6, label: 'Sunday' },
];

function fromSchedule(config: BackupScheduleOut): FormState {
  const mode = (config.gdrive_sync_mode || 'folder').toLowerCase() === 'rclone' ? 'rclone' : 'folder';
  const freq = (config.schedule_frequency || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily';
  return {
    enabled: !!config.enabled,
    schedule_time: config.schedule_time || '23:00',
    schedule_frequency: freq,
    schedule_day_of_week: config.schedule_day_of_week == null ? 6 : Number(config.schedule_day_of_week),
    gdrive_enabled: !!config.gdrive_enabled,
    gdrive_sync_mode: mode,
    gdrive_local_path: config.gdrive_local_path || '',
    gdrive_retention_count:
      config.gdrive_retention_count != null && config.gdrive_retention_count > 0
        ? String(config.gdrive_retention_count)
        : '',
    gdrive_remote: config.gdrive_remote || 'gdrive',
    gdrive_folder: config.gdrive_folder || 'Lovely Tech',
  };
}

function validateTime(value: string): string | null {
  if (!TIME_RE.test(value.trim())) return 'Enter the time as HH:MM (24-hour, 00:00–23:59).';
  return null;
}

function validateLocalPath(value: string): string | null {
  const trimmed = value.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return 'Enter your Google Drive folder path (for example G:\\My Drive\\LovelyTechPOS Backups).';
  if (trimmed.includes('..')) return 'Folder path must not contain ".." segments.';
  const looksAbsolute = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('/');
  if (!looksAbsolute) return 'Enter a full folder path, for example G:\\My Drive\\LovelyTechPOS Backups.';
  return null;
}

function validateRetention(value: string): { ok: true; count: number } | { ok: false; error: string } {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '0') return { ok: true, count: 0 };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) {
    return { ok: false, error: 'Enter a whole number between 0 (keep all) and 365.' };
  }
  return { ok: true, count: parsed };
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

export function BackupSettings({ onSaved }: { onSaved?: () => void } = {}) {
  const modal = useModal();
  const [schedule, setSchedule] = useState<BackupScheduleOut | null>(null);
  const [gdriveStatus, setGdriveStatus] = useState<GDriveStatusOut | null>(null);
  const [form, setForm] = useState<FormState>({
    enabled: false,
    schedule_time: '23:00',
    schedule_frequency: 'daily',
    schedule_day_of_week: 6,
    gdrive_enabled: false,
    gdrive_sync_mode: 'folder',
    gdrive_local_path: '',
    gdrive_retention_count: '',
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
  const [showGuide, setShowGuide] = useState(false);

  const savedRetention =
    schedule?.gdrive_retention_count != null && schedule.gdrive_retention_count > 0
      ? String(schedule.gdrive_retention_count)
      : '';

  const dirty = !!schedule && (
    form.enabled !== schedule.enabled ||
    form.schedule_time !== schedule.schedule_time ||
    form.schedule_frequency !== ((schedule.schedule_frequency || 'daily') === 'weekly' ? 'weekly' : 'daily') ||
    form.schedule_day_of_week !== (schedule.schedule_day_of_week == null ? 6 : Number(schedule.schedule_day_of_week)) ||
    form.gdrive_enabled !== schedule.gdrive_enabled ||
    form.gdrive_local_path.trim() !== (schedule.gdrive_local_path || '') ||
    form.gdrive_retention_count.trim() !== savedRetention ||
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
      const next = fromSchedule(config);
      setForm(next);
      setGdriveStatus(gdrive);
      if (!gdrive.configured) {
        setShowGuide(true);
      }
      if (gdrive.last_upload_error && gdrive.configured) {
        setTestState({
          state: 'fail',
          target: next.gdrive_sync_mode === 'folder' ? next.gdrive_local_path : next.gdrive_remote,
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

  async function testFolder() {
    if (testing || saving) return;
    const pathError = validateLocalPath(form.gdrive_local_path);
    if (pathError) {
      setFieldErrors((current) => ({ ...current, gdrive_local_path: pathError }));
      return;
    }
    setTesting(true);
    setError('');
    try {
      const result = await api<{ ok: boolean; path?: string | null; error?: string | null }>(
        '/backup/gdrive/test-folder',
        {
          method: 'POST',
          body: JSON.stringify({ path: form.gdrive_local_path.trim() }),
          timeoutMs: 15000,
        },
      );
      const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      if (result.ok) {
        const normalized = result.path || form.gdrive_local_path.trim();
        setForm((current) => ({ ...current, gdrive_local_path: normalized }));
        setTestState({
          state: 'ok',
          target: normalized,
          message: `Folder is ready and writable (checked at ${at}).`,
        });
        toast.success('Google Drive folder verified');
      } else {
        setTestState({
          state: 'fail',
          target: form.gdrive_local_path.trim(),
          message: result.error || 'Could not access the Google Drive folder.',
        });
      }
    } catch (exc) {
      setTestState({
        state: 'fail',
        target: form.gdrive_local_path.trim(),
        message: (exc as Error).message,
      });
    } finally {
      setTesting(false);
    }
  }

  async function save(part: 'gdrive' | 'schedule') {
    if (saving) return;
    const errors: Record<string, string> = {};
    let retentionCount = 0;

    if (part === 'schedule') {
      const timeError = validateTime(form.schedule_time);
      if (timeError) errors.schedule_time = timeError;
      const retCheck = validateRetention(form.gdrive_retention_count);
      if (!retCheck.ok) errors.gdrive_retention_count = retCheck.error;
      else retentionCount = retCheck.count;
    }
    if (part === 'gdrive') {
      if (form.gdrive_sync_mode === 'folder') {
        const pathError = validateLocalPath(form.gdrive_local_path);
        if (pathError) errors.gdrive_local_path = pathError;
        const retCheck = validateRetention(form.gdrive_retention_count);
        if (!retCheck.ok) errors.gdrive_retention_count = retCheck.error;
        else retentionCount = retCheck.count;
      } else {
        const remoteError = validateRemote(form.gdrive_remote);
        if (remoteError) errors.gdrive_remote = remoteError;
        const folderError = validateFolder(form.gdrive_folder);
        if (folderError) errors.gdrive_folder = folderError;
      }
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
        ? form.gdrive_sync_mode === 'folder'
          ? {
              gdrive_enabled: true,
              gdrive_sync_mode: 'folder',
              gdrive_local_path: form.gdrive_local_path.trim(),
              gdrive_retention_count: retentionCount,
              admin_password: password,
            }
          : {
              gdrive_enabled: form.gdrive_enabled,
              gdrive_sync_mode: 'rclone',
              gdrive_remote: form.gdrive_remote.trim(),
              gdrive_folder: form.gdrive_folder.trim(),
              admin_password: password,
            }
        : {
            enabled: form.enabled,
            schedule_time: form.schedule_time.trim(),
            schedule_frequency: form.schedule_frequency,
            schedule_day_of_week:
              form.schedule_frequency === 'weekly' ? form.schedule_day_of_week : null,
            timezone: schedule?.timezone || 'Asia/Colombo',
            gdrive_retention_count: retentionCount,
            admin_password: password,
          };

    setSaving(part);
    setError('');
    try {
      const updated = await api<BackupScheduleOut>('/backup/schedule', {
        method: 'PUT',
        body: JSON.stringify(payload),
        skipAuthLogout: true,
      });
      setSchedule(updated);
      const nextForm = fromSchedule(updated);
      setForm((current) => (part === 'gdrive'
        ? {
            ...current,
            gdrive_enabled: nextForm.gdrive_enabled,
            gdrive_sync_mode: nextForm.gdrive_sync_mode,
            gdrive_local_path: nextForm.gdrive_local_path,
            gdrive_retention_count: nextForm.gdrive_retention_count,
            gdrive_remote: nextForm.gdrive_remote,
            gdrive_folder: nextForm.gdrive_folder,
          }
        : {
            ...current,
            enabled: nextForm.enabled,
            schedule_time: nextForm.schedule_time,
            schedule_frequency: nextForm.schedule_frequency,
            schedule_day_of_week: nextForm.schedule_day_of_week,
            gdrive_retention_count: nextForm.gdrive_retention_count,
          }));
      if (part === 'gdrive') {
        setShowGuide(false);
        toast.success('Google Drive backup folder saved');
      } else {
        toast.success('Backup schedule saved');
      }
      try {
        setGdriveStatus(await api<GDriveStatusOut>('/backup/gdrive/status'));
      } catch {
        // Saving succeeded; status refresh error must not mask success.
      }
      onSaved?.();
    } catch (exc) {
      setError((exc as Error).message);
    } finally {
      setSaving(null);
    }
  }

  async function disconnect() {
    if (saving || testing) return;
    const confirmed = await modal.confirm({
      title: 'Disconnect Google Drive?',
      message:
        'This clears the Google Drive folder setting from the POS. It does NOT delete any backup files from Google Drive or this computer.',
      confirmText: 'Disconnect',
    });
    if (!confirmed) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to disconnect Google Drive.',
      placeholder: 'Admin password',
      confirmText: 'Disconnect',
      type: 'password',
    });
    if (!password) return;
    setSaving('disconnect');
    setError('');
    try {
      const updated = await api<BackupScheduleOut>(
        `/backup/gdrive/disconnect?admin_password=${encodeURIComponent(password)}`,
        { method: 'POST', skipAuthLogout: true },
      );
      setSchedule(updated);
      setForm((current) => ({
        ...current,
        gdrive_enabled: false,
        gdrive_local_path: '',
      }));
      setTestState({ state: 'idle' });
      toast.success('Google Drive disconnected. Existing files were kept.');
      try {
        setGdriveStatus(await api<GDriveStatusOut>('/backup/gdrive/status'));
      } catch {
        // ignore refresh failure
      }
      onSaved?.();
    } catch (exc) {
      setError((exc as Error).message);
    } finally {
      setSaving(null);
    }
  }

  const isFolderMode = form.gdrive_sync_mode === 'folder';
  const isConnected = !!gdriveStatus?.configured;
  const suggestedPaths = gdriveStatus?.suggested_paths ?? [];

  const connection = (() => {
    if (testing) {
      return {
        tone: 'neutral',
        icon: 'clock' as const,
        title: 'Testing folder…',
        detail: 'Checking folder exists and is writable.',
      };
    }
    if (testState.state === 'fail') {
      return {
        tone: 'warn',
        icon: 'warning-triangle' as const,
        title: 'Folder error',
        detail: testState.message,
      };
    }
    if (testState.state === 'ok') {
      return {
        tone: 'ok',
        icon: 'success-check' as const,
        title: isConnected ? 'Connected' : 'Folder ready',
        detail: testState.message,
      };
    }
    if (isConnected) {
      return {
        tone: 'ok',
        icon: 'success-check' as const,
        title: 'Connected',
        detail: isFolderMode
          ? (schedule?.gdrive_local_path || gdriveStatus?.local_path || 'Folder sync enabled')
          : `Legacy rclone (${gdriveStatus?.remote || form.gdrive_remote})`,
      };
    }
    return {
      tone: 'neutral',
      icon: 'ban' as const,
      title: 'Not configured',
      detail: 'Follow the 3 easy steps below to connect Google Drive for desktop.',
    };
  })();

  return (
    <div id="backup-settings-section" className="glass-panel settings-card backup-settings-card">
      <div className="settings-card-title">
        <div>
          <h3>Google Drive Backup &amp; Schedule</h3>
          <p className="muted">
            Simple folder sync using Google Drive for desktop — no Google Cloud project or OAuth passwords needed.
          </p>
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
          <section className="backup-settings-section" aria-label="Google Drive folder sync">
            <div className="backup-settings-heading">
              <h4><Icon name="cloud" size={16} /> Google Drive folder sync</h4>
              <span className={`backup-connection-state tone-${connection.tone}`}>
                <Icon name={connection.icon} size={16} />
                <span>
                  <b>{connection.title}</b>
                  <small>{connection.detail}</small>
                </span>
              </span>
            </div>

            <p className="muted backup-hint" style={{ marginTop: 0 }}>
              The POS copies verified <code>.ltbak</code> backup files into this folder.
              Google Drive for desktop uploads them to your shop Gmail automatically.
            </p>

            <div style={{ marginBottom: '0.75rem' }}>
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-expanded={showGuide}
                onClick={() => setShowGuide((prev) => !prev)}
              >
                <Icon name="info-circle" size={14} /> {showGuide ? 'Hide setup steps' : 'Show setup steps'}
              </button>
            </div>

            {showGuide && (
              <div
                className="surface-card"
                style={{
                  padding: '0.9rem 1rem',
                  marginBottom: '0.9rem',
                  border: '1px solid var(--line)',
                  borderRadius: 'var(--radius-md)',
                  display: 'grid',
                  gap: '0.45rem',
                }}
              >
                <b style={{ fontSize: 'var(--text-sm)' }}>Easy 3-step setup (no coding needed):</b>
                <ol style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem', fontSize: 'var(--text-sm)', lineHeight: 1.6 }}>
                  <li>
                    Install <b>Google Drive for desktop</b> on this server PC and sign in with the shop Gmail.{' '}
                    <a
                      href={GDRIVE_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: 'var(--accent)', fontWeight: 600 }}
                    >
                      Download Google Drive for desktop
                    </a>
                  </li>
                  <li>
                    Copy or paste your Google Drive backup folder path below (for example{' '}
                    <code>G:\My Drive\LovelyTechPOS Backups</code>). The app will create the subfolder if it does not exist.
                  </li>
                  <li>
                    Click <b>Test folder</b> to confirm it works, then click <b>Save Google Drive</b>.
                  </li>
                </ol>
              </div>
            )}

            {isFolderMode ? (
              <div style={{ display: 'grid', gap: '0.75rem' }}>
                <label style={{ display: 'grid', gap: '0.35rem' }}>
                  <span>Google Drive folder path</span>
                  <input
                    value={form.gdrive_local_path}
                    onChange={(event) => update('gdrive_local_path', event.target.value)}
                    placeholder="G:\My Drive\LovelyTechPOS Backups"
                    autoComplete="off"
                    aria-label="Google Drive folder path"
                    aria-invalid={!!fieldErrors.gdrive_local_path}
                  />
                  {fieldErrors.gdrive_local_path && (
                    <small className="backup-field-error">{fieldErrors.gdrive_local_path}</small>
                  )}
                </label>

                {suggestedPaths.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
                    <small className="muted">Detected Google Drive:</small>
                    {suggestedPaths.map((path) => (
                      <button
                        key={path}
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => update('gdrive_local_path', path)}
                      >
                        Use {path}
                      </button>
                    ))}
                  </div>
                )}

                <label style={{ display: 'grid', gap: '0.35rem', maxWidth: 320 }}>
                  <span>Keep last N Drive copies (optional)</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    step={1}
                    value={form.gdrive_retention_count}
                    onChange={(event) => update('gdrive_retention_count', event.target.value)}
                    placeholder="0 (keep all copies)"
                    aria-label="Keep last N Drive copies"
                    aria-invalid={!!fieldErrors.gdrive_retention_count}
                  />
                  <small className="muted">
                    Leave blank or 0 to keep all. Only old copies in the Drive folder are pruned — local backups are never deleted.
                  </small>
                  {fieldErrors.gdrive_retention_count && (
                    <small className="backup-field-error">{fieldErrors.gdrive_retention_count}</small>
                  )}
                </label>
              </div>
            ) : (
              <div className="backup-field-grid">
                <label>
                  <span>Remote name (legacy rclone)</span>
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
            )}

            {gdriveStatus?.last_upload_success_at && (
              <p className="muted backup-hint">
                Last copy to Google Drive:{' '}
                {formatZonedDateTime(gdriveStatus.last_upload_success_at, schedule.timezone)}{' '}
                ({relativeTime(gdriveStatus.last_upload_success_at)})
              </p>
            )}

            <div className="button-row backup-settings-actions">
              {isFolderMode && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={testing || !!saving || !form.gdrive_local_path.trim()}
                  onClick={testFolder}
                >
                  {testing ? <><span className="spinner" /> Testing…</> : <><Icon name="folder" size={15} /> Test folder</>}
                </button>
              )}
              <button
                type="button"
                className="btn-primary"
                disabled={!!saving || testing}
                onClick={() => save('gdrive')}
              >
                {saving === 'gdrive' ? 'Saving…' : 'Save Google Drive'}
              </button>
              {isConnected && (
                <button
                  type="button"
                  className="btn-ghost-danger btn-sm"
                  disabled={!!saving || testing}
                  onClick={disconnect}
                >
                  {saving === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
                </button>
              )}
            </div>
          </section>

          <section className="backup-settings-section" aria-label="Backup schedule">
            <div className="backup-settings-heading">
              <h4><Icon name="clock" size={16} /> Automatic backup schedule</h4>
              <span className="muted">Runs on SERVER only</span>
            </div>

            <label className="toggle-row backup-toggle">
              <span>
                <b>Enable automatic backup</b>
                <small>
                  Creates a verified local backup at the chosen time and copies it to Google Drive if configured.
                </small>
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
                <span>Frequency</span>
                <select
                  value={form.schedule_frequency}
                  onChange={(event) => update('schedule_frequency', event.target.value as 'daily' | 'weekly')}
                  aria-label="Backup frequency"
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </select>
              </label>

              {form.schedule_frequency === 'weekly' && (
                <label>
                  <span>Day of week</span>
                  <select
                    value={form.schedule_day_of_week}
                    onChange={(event) => update('schedule_day_of_week', Number(event.target.value))}
                    aria-label="Backup day of week"
                  >
                    {WEEKDAYS.map((day) => (
                      <option key={day.value} value={day.value}>{day.label}</option>
                    ))}
                  </select>
                </label>
              )}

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
                <small>Last Google Drive copy</small>
                <b>{schedule.last_upload_success_at
                  ? `${formatZonedDateTime(schedule.last_upload_success_at, schedule.timezone)} (${relativeTime(schedule.last_upload_success_at)})`
                  : 'Never'}</b>
              </div>
              <div>
                <small>Next scheduled run</small>
                <b>{form.enabled
                  ? nextScheduledRunLabel(
                      form.schedule_time,
                      schedule.timezone,
                      new Date(),
                      form.schedule_frequency,
                      form.schedule_day_of_week,
                    )
                  : 'Automatic backup is off'}</b>
              </div>
            </div>

            {schedule.last_backup_error && (
              <p className="backup-field-error" style={{ marginTop: '0.5rem' }}>
                Last backup error: {schedule.last_backup_error}
              </p>
            )}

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
    </div>
  );
}
