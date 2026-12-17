import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Icon, type IconName } from '../../components/Icon';
import {
  emptyQueue,
  gdriveBackupView,
  localBackupView,
  type BackupStatusPlus,
  type BackupTone,
  type UploadQueueCounts,
} from './backupStatus';

const TONE_ICON: Record<BackupTone, IconName> = {
  ok: 'success-check',
  warn: 'warning-triangle',
  danger: 'danger-circle',
  neutral: 'info-circle',
};

export function BackupStatusWidget({
  isAdmin,
  onNavigate,
  onClose,
}: {
  isAdmin: boolean;
  onNavigate: (key: string) => void;
  onClose?: () => void;
}) {
  const [status, setStatus] = useState<BackupStatusPlus | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError('');
    try {
      setStatus(await api<BackupStatusPlus>('/backup/status/plus'));
    } catch (exc) {
      setStatus(null);
      setError((exc as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const schedule = status?.backup_schedule;
  const autoEnabled = schedule?.enabled ?? schedule?.auto_enabled ?? null;
  const local = localBackupView({
    autoEnabled,
    lastSuccess: schedule?.last_backup_success_at ?? status?.last_backup_time ?? null,
  });

  const gdriveConfigured = schedule?.gdrive_configured ?? schedule?.gdrive_enabled ?? null;
  const queue: UploadQueueCounts = schedule?.queue ?? {
    ...emptyQueue(),
    pending: schedule?.upload_pending ?? 0,
    failed: schedule?.upload_failed ?? 0,
    abandoned: schedule?.upload_abandoned ?? (schedule?.upload_problem ? 1 : 0),
  };
  const driveView = gdriveBackupView({
    configured: gdriveConfigured,
    lastSuccess: schedule?.last_upload_success_at,
    lastError: schedule?.last_upload_error,
    queue,
  });
  // Cashiers cannot open Settings or the Backup page. Keep the status
  // read-only and point them at their administrator instead of dead links.
  const drive = !isAdmin && gdriveConfigured === false
    ? { ...driveView, detail: 'Ask your administrator to connect Google Drive.' }
    : driveView;
  const localDetail = !isAdmin && (local.tone === 'warn' || local.tone === 'danger')
    ? 'Ask your administrator to check backups.'
    : local.detail;

  return (
    <div
      className="surface-card backup-widget"
      data-testid="backup-status-widget"
      style={{ padding: '1rem' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
        <h3 style={{ margin: 0, fontSize: 'var(--text-sm)', fontWeight: 700, letterSpacing: '-0.02em' }}>Backup Status</h3>
        {onClose && (
          <button
            type="button"
            className="icon-button"
            aria-label="Hide Backup Status"
            onClick={onClose}
            style={{ width: '26px', height: '26px' }}
          >
            <Icon name="close-x" size={15} />
          </button>
        )}
      </div>

      {loading && !status ? (
        <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}><span className="spinner" /> Checking backups…</p>
      ) : error ? (
        <div>
          <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: 'var(--text-sm)' }}>
            Backup status unavailable. {error}
          </p>
          <button type="button" className="btn-secondary btn-sm" onClick={load}>Retry</button>
        </div>
      ) : (
        <>
          <div className={`backup-status-line tone-${local.tone}`}>
            <span className="backup-status-line-icon"><Icon name={TONE_ICON[local.tone]} size={18} /></span>
            <span>
              <b>{local.label}</b>
              <small>{localDetail}</small>
            </span>
          </div>
          <div className={`backup-status-line tone-${drive.tone}`}>
            <span className="backup-status-line-icon"><Icon name={TONE_ICON[drive.tone]} size={18} /></span>
            <span>
              <b>{drive.label}</b>
              <small>{drive.detail}</small>
            </span>
          </div>
          {isAdmin && (
            <div style={{ marginTop: '0.5rem', textAlign: 'right' }}>
              <button type="button" className="ghost" onClick={() => onNavigate('Backup')} style={{ fontSize: 'var(--text-xs)' }}>
                Manage backups →
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
