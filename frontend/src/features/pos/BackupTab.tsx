import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { PitrRestoreDialog } from './PitrRestoreDialog';
import { BackupSettings } from '../backup/BackupSettings';
import {
  formatZonedDateTime,
  gdriveBadge,
  isRetryableUpload,
  localBadge,
  relativeTime,
  type BackupCleanupPreview,
  type BackupCleanupResult,
  type BackupDeleteResult,
  type BackupPointRow,
  type BackupStatusPlus,
  type DrillStatus,
  type GDriveStatusOut,
} from '../backup/backupStatus';

function formatBytes(value?: number | null): string {
  if (value == null) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function BackupTab({ onError, onNavigate, isAdmin = false }: {
  onError: (message: string) => void;
  onNavigate?: (key: string) => void;
  isAdmin?: boolean;
}) {
  const modal = useModal();
  const [rows, setRows] = useState<BackupPointRow[]>([]);
  const [statusPlus, setStatusPlus] = useState<BackupStatusPlus | null>(null);
  const [gdrive, setGdrive] = useState<GDriveStatusOut | null>(null);
  const [gdriveError, setGdriveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [driveRunBusy, setDriveRunBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [showPitr, setShowPitr] = useState(false);
  const [loading, setLoading] = useState(true);
  const [lastDrill, setLastDrill] = useState<DrillStatus | null>(null);
  const [drillError, setDrillError] = useState(false);
  const [drillRunning, setDrillRunning] = useState(false);
  const [drillPhase, setDrillPhase] = useState<'idle' | 'backup' | 'drill'>('idle');
  const [drillRunMessage, setDrillRunMessage] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [retrying, setRetrying] = useState<Set<string>>(new Set());
  const [bulkRetrying, setBulkRetrying] = useState(false);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);
  const [manageError, setManageError] = useState('');
  const [cleanupDays, setCleanupDays] = useState('30');
  const [cleanupKeepLatest, setCleanupKeepLatest] = useState(true);
  const [cleanupPreview, setCleanupPreview] = useState<BackupCleanupPreview | null>(null);
  const [cleanupPreviewing, setCleanupPreviewing] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupProgress, setCleanupProgress] = useState('');
  const [cleanupError, setCleanupError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  async function load() {
    setLoading(true);
    const [pointsResult, drillResult, gdriveResult, statusResult] = await Promise.allSettled([
      api<BackupPointRow[]>('/backup/points'),
      api<DrillStatus>('/backup/last-drill'),
      api<GDriveStatusOut>('/backup/gdrive/status'),
      api<BackupStatusPlus>('/backup/status/plus'),
    ]);
    if (pointsResult.status === 'fulfilled') setRows(pointsResult.value);
    else onError((pointsResult.reason as Error).message);
    if (drillResult.status === 'fulfilled') {
      setLastDrill(drillResult.value);
      setDrillError(false);
    } else {
      setLastDrill(null);
      setDrillError(true);
    }
    if (gdriveResult.status === 'fulfilled') {
      setGdrive(gdriveResult.value);
      setGdriveError('');
    } else {
      setGdrive(null);
      setGdriveError((gdriveResult.reason as Error).message);
    }
    if (statusResult.status === 'fulfilled') setStatusPlus(statusResult.value);
    else setStatusPlus(null);
    setLoading(false);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function importFile(file: File) {
    const upload = () => {
      const form = new FormData();
      form.append('file', file);
      return api('/backup/import-file', { method: 'POST', body: form, timeoutMs: 120000 });
    };
    try {
      setImportBusy(true);
      try {
        await upload();
      } catch (exc) {
        const message = (exc as Error).message || '';
        const transient = message.startsWith('Cannot reach the POS server') ||
          message.startsWith('Request timed out') || /^HTTP 5\d\d/.test(message);
        if (!transient) throw exc;
        await new Promise((resolve) => setTimeout(resolve, 800));
        await upload();
      }
      await load();
      toast.success('Backup imported. Verify to restore.');
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setImportBusy(false);
    }
  }

  async function create() {
    try {
      setBusy(true);
      await api('/backup/create', {
        method: 'POST',
        body: JSON.stringify({ filename: `lovely-tech-${Date.now()}.ltbak` }),
      });
      await load();
      toast.success('Encrypted PostgreSQL backup created and verified.');
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(id: string) {
    try {
      await api(`/backup/verify/${id}`, { method: 'POST' });
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    }
  }

  async function sync(id: string) {
    if (!gdrive?.configured) {
      onError('Google Drive folder is not configured. Set your Google Drive folder in Backup Settings below.');
      return;
    }
    try {
      const result = await api<{ backup_id: string; sync_state: string; remote_path: string }>(
        `/backup/sync/${id}`,
        { method: 'POST', timeoutMs: 60000 },
      );
      toast.success(`Backup copied to Google Drive (${result.remote_path}).`);
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    }
  }

  async function backupNowToDrive() {
    if (driveRunBusy || busy || drillRunning) return;
    if (!gdrive?.configured) {
      onError('Google Drive folder is not configured. Set your Google Drive folder in Backup Settings below.');
      return;
    }
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to create a verified backup and copy it to Google Drive.',
      placeholder: 'Admin password',
      confirmText: 'Backup Now',
      type: 'password',
    });
    if (!password) return;
    try {
      setDriveRunBusy(true);
      const result = await api<{
        backup_id: string;
        filename: string;
        remote_path?: string | null;
        upload_ok?: boolean | null;
      }>(`/backup/run-now?admin_password=${encodeURIComponent(password)}`, {
        method: 'POST',
        timeoutMs: 120000,
        skipAuthLogout: true,
      });
      await load();
      if (result.upload_ok) {
        toast.success(`Backup verified and copied to Google Drive (${result.filename}).`);
      } else {
        onError(`Local backup ${result.filename} was verified, but copying to Google Drive failed. Check your Google Drive folder.`);
      }
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setDriveRunBusy(false);
    }
  }

  async function retryUpload(row: BackupPointRow) {
    if (retrying.has(row.backup_id) || !row.queue_id) return;
    const confirmed = await modal.confirm({
      title: 'Retry Google Drive upload',
      message: `Retry Google Drive upload for ${row.filename}? This will attempt the upload again.`,
      confirmText: 'Retry Upload',
    });
    if (!confirmed) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to retry this upload.',
      placeholder: 'Admin password',
      confirmText: 'Retry Upload',
      type: 'password',
    });
    if (!password) return;
    setRetrying((current) => new Set(current).add(row.backup_id));
    try {
      await api(
        `/backup/upload/retry/${row.queue_id}?admin_password=${encodeURIComponent(password)}`,
        { method: 'POST', skipAuthLogout: true },
      );
      toast.success('Google Drive upload queued for retry');
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setRetrying((current) => {
        const next = new Set(current);
        next.delete(row.backup_id);
        return next;
      });
    }
  }

  async function retryAllAbandoned() {
    if (bulkRetrying) return;
    const count = gdrive?.queue.abandoned || 0;
    const confirmed = await modal.confirm({
      title: 'Retry all abandoned uploads',
      message: `Retry all ${count} abandoned Google Drive upload${count === 1 ? '' : 's'}? Each file will be uploaded again.`,
      confirmText: 'Retry All',
    });
    if (!confirmed) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to retry abandoned uploads.',
      placeholder: 'Admin password',
      confirmText: 'Retry All',
      type: 'password',
    });
    if (!password) return;
    setBulkRetrying(true);
    try {
      const result = await api<{ count_reset: number }>(
        `/backup/upload/retry-all-abandoned?admin_password=${encodeURIComponent(password)}`,
        { method: 'POST', skipAuthLogout: true },
      );
      toast.success(`${result.count_reset} upload${result.count_reset === 1 ? '' : 's'} queued for retry`);
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setBulkRetrying(false);
    }
  }

  async function deleteBackup(row: BackupPointRow) {
    if (!isAdmin || deleteBusyId || cleanupBusy) return;
    setManageError('');
    const isLatest = latestVerified?.backup_id === row.backup_id;
    const latestWarning = isLatest
      ? ' This is your latest backup. Deleting it means your next backup will not restore to the most recent state.'
      : '';
    const confirmed = await modal.confirm({
      title: 'Delete backup?',
      message: `Delete backup ${row.filename}? This removes the local file AND the Google Drive copy. This cannot be undone.${latestWarning}`,
      confirmText: 'Delete Backup',
    });
    if (!confirmed) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to delete this backup.',
      placeholder: 'Admin password',
      confirmText: 'Delete Backup',
      type: 'password',
    });
    if (!password) return;
    setDeleteBusyId(row.backup_id);
    try {
      const confirmParam = isLatest ? '&confirm_latest=true' : '';
      const result = await api<BackupDeleteResult>(
        `/backup/points/${row.backup_id}?admin_password=${encodeURIComponent(password)}${confirmParam}`,
        { method: 'DELETE', timeoutMs: 60000, skipAuthLogout: true },
      );
      if (!result.local_deleted) {
        setManageError(
          `The backup record was removed, but the local file could not be deleted${result.local_error ? `: ${result.local_error}` : '.'}`,
        );
      } else if (result.remote_deleted) {
        toast.success('Backup deleted (local + remote)');
      } else if (result.remote_attempted) {
        toast.success('Backup deleted (local only — remote cleanup failed)');
      } else {
        toast.success('Backup deleted (local only — no remote copy)');
      }
    } catch (exc) {
      setManageError((exc as Error).message);
    } finally {
      setDeleteBusyId(null);
      await load();
    }
  }

  function cleanupDayValue(): number | null {
    const value = Number(cleanupDays);
    if (!Number.isInteger(value) || value < 7 || value > 365) {
      setCleanupError('Enter a whole number of days between 7 and 365.');
      return null;
    }
    setCleanupError('');
    return value;
  }

  async function previewCleanup() {
    if (!isAdmin || cleanupPreviewing || cleanupBusy) return;
    const days = cleanupDayValue();
    if (days === null) return;
    setCleanupPreviewing(true);
    setCleanupPreview(null);
    try {
      const preview = await api<BackupCleanupPreview>('/backup/cleanup/preview', {
        method: 'POST',
        body: JSON.stringify({
          older_than_days: days,
          keep_latest_verified: cleanupKeepLatest,
        }),
      });
      setCleanupPreview(preview);
      if (preview.count === 0) {
        setCleanupError('');
      }
    } catch (exc) {
      setCleanupError((exc as Error).message);
    } finally {
      setCleanupPreviewing(false);
    }
  }

  async function executeCleanup() {
    if (!isAdmin || cleanupBusy || !cleanupPreview || cleanupPreview.count === 0) return;
    const days = cleanupDayValue();
    if (days === null) return;
    const total = cleanupPreview.count;
    const confirmed = await modal.confirm({
      title: 'Delete old backups?',
      message: `Delete ${total} backup${total === 1 ? '' : 's'} older than ${days} days? This removes the local ${total === 1 ? 'file' : 'files'} AND the Google Drive ${total === 1 ? 'copy' : 'copies'}. ${cleanupKeepLatest ? 'The latest verified backup will be kept. ' : ''}This cannot be undone.`,
      confirmText: `Delete ${total} Backup${total === 1 ? '' : 's'}`,
    });
    if (!confirmed) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to delete old backups.',
      placeholder: 'Admin password',
      confirmText: 'Delete Backups',
      type: 'password',
    });
    if (!password) return;

    setCleanupBusy(true);
    setCleanupError('');
    setCleanupProgress(`Deleting 1/${total}…`);
    let deleted = 0;
    let failed = 0;
    let moreRemaining = total;
    let lastError = '';
    try {
      // The server processes at most 50 per call. Stop when a call deletes
      // nothing (for example a backup is uploading and was skipped), so an
      // unremovable candidate can never cause an infinite loop.
      for (let guard = 0; guard < 20 && moreRemaining > 0; guard += 1) {
        const result = await api<BackupCleanupResult>('/backup/cleanup/execute', {
          method: 'POST',
          body: JSON.stringify({
            older_than_days: days,
            keep_latest_verified: cleanupKeepLatest,
            admin_password: password,
          }),
          timeoutMs: 120000,
          skipAuthLogout: true,
        });
        deleted += result.deleted_count;
        failed += result.failed.length;
        moreRemaining = result.more_remaining;
        if (result.failed.length > 0) lastError = result.failed[0].error;
        setCleanupProgress(`Deleting ${Math.min(deleted + (moreRemaining > 0 ? 1 : 0), total)}/${total}…`);
        if (result.deleted_count === 0) break;
      }
      if (deleted > 0) {
        toast.success(`${deleted} backup${deleted === 1 ? '' : 's'} deleted, ${failed} failed`);
        setCleanupPreview(null);
      } else {
        setCleanupError(lastError || 'No backups were deleted.');
      }
      if (moreRemaining > 0) {
        setManageError(
          `${moreRemaining} backup${moreRemaining === 1 ? '' : 's'} still remain${lastError ? ` (${lastError})` : ''}. Run the cleanup again to continue.`,
        );
      }
      await load();
    } catch (exc) {
      setCleanupError((exc as Error).message);
    } finally {
      setCleanupBusy(false);
      setCleanupProgress('');
    }
  }

  async function runDrill() {
    if (drillRunning) return;
    const confirmed = await modal.confirm({
      title: 'Run restore drill?',
      message: 'Run restore drill? This validates that your latest backup is restorable. It takes 5-10 seconds. Your live data is not touched.',
      confirmText: 'Run Drill',
    });
    if (!confirmed) return;

    // The drill compares the backup with the live database, so a backup taken
    // hours ago can look "wrong" after a busy day. Offer a fresh backup first.
    const latestTime = latestVerified
      ? new Date(latestVerified.verified_at || latestVerified.created_at || 0).getTime()
      : Number.NaN;
    const ageHours = Number.isFinite(latestTime)
      ? Math.max(0, (Date.now() - latestTime) / 3_600_000)
      : Number.POSITIVE_INFINITY;
    const stale = !latestVerified || ageHours > 6;
    let createFresh = false;
    if (stale) {
      const ageLabel = !latestVerified
        ? 'There is no verified backup yet.'
        : ageHours < 1
        ? `The latest verified backup is ${Math.max(1, Math.round(ageHours * 60))} minutes old.`
        : `The latest verified backup is ${ageHours.toFixed(1)} hours old.`;
      createFresh = await modal.confirm({
        title: 'Create a fresh backup first?',
        message: `${ageLabel} The drill compares the backup with the current database, so a fresh backup gives accurate results. Create a fresh backup before running the drill?`,
        confirmText: 'Create Backup & Run',
        cancelText: 'Use Existing Backup',
      });
    }

    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to run the restore drill.',
      placeholder: 'Admin password',
      confirmText: 'Run Drill',
      type: 'password',
    });
    if (!password) return;
    setDrillRunning(true);
    setDrillPhase(createFresh ? 'backup' : 'drill');
    setDrillRunMessage(null);
    let phaseTimer: number | undefined;
    if (createFresh) {
      // The server creates the backup and starts the drill in one request; this
      // keeps the button label honest while that first phase runs.
      phaseTimer = window.setTimeout(() => setDrillPhase('drill'), 4000);
    }
    try {
      const freshParam = createFresh ? '&create_fresh_backup_before=true' : '';
      const result = await api<{
        ok: boolean;
        status: string;
        elapsed_seconds: number;
        log_excerpt: string;
        failure_reason?: string | null;
      }>(`/backup/run-drill?admin_password=${encodeURIComponent(password)}${freshParam}`, {
        method: 'POST',
        timeoutMs: createFresh ? 120000 : 70000,
        skipAuthLogout: true,
      });
      if (result.ok) {
        const text = `Drill PASSED in ${Number(result.elapsed_seconds).toFixed(1)}s`;
        setDrillRunMessage({ tone: 'ok', text });
        toast.success(text);
      } else {
        setDrillRunMessage({
          tone: 'warn',
          text: `Drill FAILED — ${result.failure_reason || 'see the drill log below'}`,
        });
      }
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      if (phaseTimer !== undefined) window.clearTimeout(phaseTimer);
      setDrillPhase('idle');
      setDrillRunning(false);
    }
  }

  const verifiedRows = rows.filter((row) => String(row.state).toUpperCase() === 'VERIFIED');
  const latestVerified = verifiedRows.reduce<BackupPointRow | null>((latest, row) => {
    const rowTime = new Date(row.verified_at || row.created_at || 0).getTime();
    if (!latest) return row;
    const latestTime = new Date(latest.verified_at || latest.created_at || 0).getTime();
    return rowTime > latestTime ? row : latest;
  }, null);
  const localLastSuccess = statusPlus?.last_backup_time || latestVerified?.verified_at || null;
  const autoEnabled = statusPlus?.backup_schedule?.enabled
    ?? statusPlus?.backup_schedule?.auto_enabled
    ?? null;

  const gdriveFailed = (gdrive?.queue.failed || 0) + (gdrive?.queue.abandoned || 0);
  const gdrivePending = (gdrive?.queue.pending || 0) + (gdrive?.queue.in_progress || 0);
  const gdriveTone = !gdrive
    ? 'neutral'
    : !gdrive.configured
    ? 'neutral'
    : gdriveFailed > 0 || gdrivePending > 0
    ? 'warn'
    : gdrive.last_upload_success_at
    ? 'ok'
    : 'warn';

  const drillPending = loading && !lastDrill && !drillError;
  const drillAgeMs = lastDrill?.timestamp ? Date.now() - new Date(lastDrill.timestamp).getTime() : Infinity;
  const drillOverdue = !drillError && !drillPending && (!Number.isFinite(drillAgeMs) || drillAgeMs > 30 * 24 * 60 * 60 * 1000);
  const drillLabel = lastDrill && lastDrill.status !== 'NEVER' && lastDrill.timestamp
    ? `${new Date(lastDrill.timestamp).toLocaleString()} — ${lastDrill.status}${lastDrill.duration_seconds != null ? ` (${Number(lastDrill.duration_seconds).toFixed(1)}s)` : ''}`
    : 'Never run';
  const drillTone = drillError || drillOverdue || lastDrill?.status === 'FAIL' ? 'warn' : drillPending ? '' : 'ok';

  return <section className="glass panel">
    <h2>Backup / Restore</h2>
    <p className="muted">Only VERIFIED local backups are valid restore points. Google Drive is an independent off-site copy and is shown separately.</p>

    {/* Requirement 1 — independent local vs Google Drive summary blocks. */}
    <div className="backup-summary-grid">
      <div className={`backup-summary-card tone-${latestVerified ? 'ok' : 'warn'}`}>
        <div className="backup-summary-head">
          <Icon name="database-upload" size={18} />
          <b>Local Backup</b>
          <span className={`backup-status-pill tone-${latestVerified ? 'ok' : 'warn'}`}>
            {latestVerified ? 'VERIFIED' : 'NO VERIFIED BACKUP'}
          </span>
        </div>
        <p>
          Last successful: <b>{localLastSuccess ? relativeTime(localLastSuccess) : 'never'}</b>
          {localLastSuccess && <span className="muted"> · {formatZonedDateTime(localLastSuccess)}</span>}
        </p>
        <small className="muted">
          {autoEnabled === false
            ? 'Automatic backup is disabled — manual backups only.'
            : autoEnabled === true
            ? 'Automatic backup is enabled.'
            : 'Schedule status unavailable.'}
        </small>
      </div>

      <div className={`backup-summary-card tone-${gdriveTone}`}>
        <div className="backup-summary-head">
          <Icon name="cloud" size={18} />
          <b>Google Drive</b>
          <span className={`backup-status-pill tone-${gdriveTone}`}>
            {!gdrive
              ? 'UNAVAILABLE'
              : !gdrive.configured
              ? 'NOT CONFIGURED'
              : gdriveFailed > 0
              ? `${gdriveFailed} FAILED`
              : gdrivePending > 0
              ? `${gdrivePending} PENDING`
              : gdrive.last_upload_success_at
              ? 'SYNCED'
              : 'NOT UPLOADED'}
          </span>
        </div>
        {!gdrive ? (
          <p className="muted">{gdriveError || 'Google Drive status is unavailable.'}</p>
        ) : !gdrive.configured ? (
          <p>
            Not configured. Set your Google Drive for desktop folder below in Backup Settings.
          </p>
        ) : (
          <>
            {gdrive.local_path && (
              <p className="muted" style={{ margin: '0.2rem 0', fontSize: 'var(--text-xs)', wordBreak: 'break-all' }}>
                Folder: <b>{gdrive.local_path}</b>
              </p>
            )}
            <p>
              Last copy to Drive:{' '}
              <b>{gdrive.last_upload_success_at ? relativeTime(gdrive.last_upload_success_at) : 'never'}</b>
              {gdrive.last_upload_success_at && (
                <span className="muted"> · {formatZonedDateTime(gdrive.last_upload_success_at)}</span>
              )}
            </p>
            {gdrive.last_upload_error && (
              <p className="backup-upload-error" style={{ margin: '0.2rem 0' }}>{gdrive.last_upload_error}</p>
            )}
            <small className="muted">
              {(gdrive.sync_mode || 'folder') === 'folder'
                ? 'Copies verified .ltbak files into this folder; Google Drive for desktop uploads them automatically.'
                : `Pending ${gdrive.queue.pending + gdrive.queue.in_progress} · Failed ${gdrive.queue.failed} · Abandoned ${gdrive.queue.abandoned}`}
            </small>
          </>
        )}
      </div>
    </div>

    <div className={`backup-drill-status ${drillTone}`}>
      {drillPending
        ? <span><b>Last restore drill:</b> checking…</span>
        : drillError
        ? <span className="backup-drill-warning">Restore drill status: could not load — check backend</span>
        : <>
            <span><b>Last restore drill:</b> {drillLabel}</span>
            <span className="restore-drill-info" title="Restore Drill tests if your backup can be safely restored. Click 'Run Drill' in Backup settings to test." aria-label="Restore Drill tests if your backup can be safely restored. Click 'Run Drill' in Backup settings to test."><Icon name="info-circle" size={14} /></span>
            {lastDrill?.backup_filename && <span className="muted"> · {lastDrill.backup_filename}</span>}
            {lastDrill?.failure_reason && <div className="backup-drill-detail">{lastDrill.failure_reason}</div>}
            {drillOverdue && <div className="backup-drill-warning">Restore drill overdue — run the drill from this page.</div>}
          </>}
    </div>
    {drillRunMessage && (
      <div className={`backup-run-result tone-${drillRunMessage.tone}`} role="status">
        {drillRunMessage.text}
      </div>
    )}

    <div className="button-row backup-toolbar">
      <button className="btn-primary btn-md" disabled={busy || driveRunBusy || drillRunning} onClick={create}>
        {busy ? 'Creating verified backup…' : 'Create Verified PostgreSQL Backup'}
      </button>
      {isAdmin && (
        <button
          type="button"
          className="btn-secondary btn-md"
          disabled={driveRunBusy || busy || drillRunning}
          onClick={backupNowToDrive}
          title={gdrive?.configured ? 'Create a verified backup and copy it to Google Drive' : 'Configure your Google Drive folder in Backup Settings first'}
        >
          {driveRunBusy ? <><span className="spinner" /> Backing up to Drive…</> : <><Icon name="cloud-upload" size={15} /> Backup Now to Google Drive</>}
        </button>
      )}
      <button
        type="button"
        className="btn-secondary btn-md"
        disabled={drillRunning}
        onClick={runDrill}
      >
        {drillRunning
          ? <><span className="spinner" /> {drillPhase === 'backup' ? 'Creating fresh backup…' : 'Running drill…'}</>
          : <><Icon name="shield-check" size={15} /> Run Restore Drill</>}
      </button>
      <button className="btn-secondary btn-md" disabled={importBusy} onClick={() => fileRef.current?.click()}>
        {importBusy ? 'Importing…' : <><Icon name="folder" size={15} /> Import .ltbak File</>}
      </button>
      <input ref={fileRef} type="file" accept=".ltbak" style={{ display: 'none' }} onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void importFile(file);
        event.target.value = '';
      }} />
      <button className="btn-danger btn-md" onClick={() => setShowPitr(true)}>
        <Icon name="hourglass" size={15} /> Restore from Point-in-Time
      </button>
      {!!gdrive?.queue.abandoned && (
        <button type="button" className="btn-secondary" disabled={bulkRetrying} onClick={retryAllAbandoned}>
          {bulkRetrying ? <><span className="spinner" /> Retrying…</> : `Retry All Abandoned (${gdrive.queue.abandoned})`}
        </button>
      )}
      <button type="button" className="btn-secondary btn-sm" onClick={load} disabled={loading}>Refresh</button>
    </div>

    {loading && rows.length === 0 && <p className="muted"><span className="spinner" /> Loading backups…</p>}
    {manageError && (
      <div className="error-banner" role="alert">
        <span>{manageError}</span>
        <button type="button" className="error-dismiss" aria-label="Dismiss error" onClick={() => setManageError('')}>
          <Icon name="close-x" size={16} />
        </button>
      </div>
    )}
    {rows.map((row) => {
      const local = localBadge(row.state);
      const drive = gdriveBadge(row.upload_status);
      const rowRetrying = retrying.has(row.backup_id);
      return (
        <div className="backup-data-row" key={row.backup_id}>
          <div className="backup-data-name">
            <b className="backup-file-name" title={row.filename}>{row.filename}</b>
            <span className="backup-row-time" title={row.verified_at ? new Date(row.verified_at).toLocaleString() : ''}>
              {row.verified_at
                ? `Verified ${relativeTime(row.verified_at)}`
                : row.created_at
                ? `Created ${relativeTime(row.created_at)}`
                : 'No timestamp'}
            </span>
          </div>

          <div className="backup-data-statuses">
            <div className="backup-status-cell">
              <small>Local</small>
              <span className={`backup-status-pill tone-${local.tone}`}>{local.label}</span>
            </div>
            <div className="backup-status-cell">
              <small>Google Drive</small>
              <span className={`backup-status-pill tone-${drive.tone}`}>{drive.label}</span>
              {isRetryableUpload(row.upload_status) && row.upload_error && (
                <em className="backup-upload-error" title={row.upload_error}>
                  {row.upload_error}
                </em>
              )}
              {row.upload_status === 'PENDING' && row.upload_attempts != null && row.upload_attempts > 0 && (
                <em className="backup-upload-error">Attempt {row.upload_attempts}</em>
              )}
            </div>
          </div>

          <div className="backup-row-actions">
            <button className="btn-secondary btn-sm" onClick={() => verify(row.backup_id)}>Verify</button>
            {isAdmin && (
              <button
                type="button"
                className="btn-danger btn-md backup-delete-btn"
                disabled={!!deleteBusyId || cleanupBusy}
                onClick={() => deleteBackup(row)}
              >
                {deleteBusyId === row.backup_id
                  ? <><span className="spinner" /> Deleting…</>
                  : <><Icon name="trash" size={14} /> Delete</>}
              </button>
            )}
            {isRetryableUpload(row.upload_status) && row.queue_id && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={rowRetrying}
                onClick={() => retryUpload(row)}
              >
                {rowRetrying ? <><span className="spinner" /> Retrying…</> : 'Retry Upload'}
              </button>
            )}
            {!row.queue_id && row.state === 'VERIFIED' && row.sync_state !== 'SYNCED' && (
              <button className="btn-secondary btn-sm" onClick={() => sync(row.backup_id)}>Sync Google Drive</button>
            )}
            {row.state === 'VERIFIED' && (
              <button className="btn-danger btn-sm" onClick={async () => {
                const confirmed = await modal.confirm({
                  title: 'Restore this backup?',
                  message: 'Restore this verified backup? Current database will be replaced after a safety backup.',
                  confirmText: 'Restore',
                });
                if (!confirmed) return;
                const password = await modal.prompt({
                  title: 'Admin re-authentication',
                  message: 'Enter the admin password to restore this backup.',
                  placeholder: 'Admin password',
                  confirmText: 'Restore',
                  type: 'password',
                });
                if (!password) return;
                try {
                  await api(
                    `/backup/restore/${row.backup_id}?confirm=true&admin_password=${encodeURIComponent(password)}`,
                    { method: 'POST', skipAuthLogout: true },
                  );
                  toast.success('Restore completed. Please log in again if the server session was reset.');
                } catch (exc) {
                  onError((exc as Error).message);
                }
              }}>Restore</button>
            )}
          </div>
        </div>
      );
    })}
    {!loading && rows.length === 0 && <p className="muted">No backups yet. Create one to enable restore points.</p>}

    {isAdmin && (
      <details className="backup-cleanup">
        <summary>
          <span><Icon name="trash" size={16} /> Cleanup Old Backups</span>
          <small className="muted">Remove old local files and their Google Drive copies.</small>
        </summary>
        <div className="backup-cleanup-body">
          <div className="backup-cleanup-controls">
            <label>
              <span>Delete backups older than</span>
              <span className="backup-cleanup-days">
                <input
                  type="number"
                  min={7}
                  max={365}
                  step={1}
                  value={cleanupDays}
                  onChange={(event) => {
                    setCleanupDays(event.target.value);
                    setCleanupPreview(null);
                    setCleanupError('');
                  }}
                  aria-label="Delete backups older than days"
                  disabled={cleanupBusy}
                />
                <span>days</span>
              </span>
            </label>
            <label className="backup-cleanup-check">
              <input
                type="checkbox"
                checked={cleanupKeepLatest}
                onChange={(event) => {
                  setCleanupKeepLatest(event.target.checked);
                  setCleanupPreview(null);
                  setCleanupError('');
                }}
                disabled={cleanupBusy}
              />
              <span>Always keep the latest verified backup</span>
            </label>
          </div>
          <p className="muted backup-hint">
            Allowed range: 7–365 days. Backups that are currently uploading are skipped.
          </p>

          {cleanupError && <div className="error-banner" role="alert"><span>{cleanupError}</span></div>}

          <div className="button-row backup-cleanup-actions">
            <button
              type="button"
              className="btn-secondary"
              disabled={cleanupPreviewing || cleanupBusy}
              onClick={previewCleanup}
            >
              {cleanupPreviewing
                ? <><span className="spinner" /> Checking…</>
                : <><Icon name="search" size={15} /> Preview</>}
            </button>
            {cleanupPreview && cleanupPreview.count > 0 && (
              <button
                type="button"
                className="btn-danger btn-md"
                disabled={cleanupBusy || cleanupPreviewing}
                onClick={executeCleanup}
              >
                {cleanupBusy
                  ? <><span className="spinner" /> {cleanupProgress || 'Deleting…'}</>
                  : <><Icon name="trash" size={15} /> Delete {cleanupPreview.count} backup{cleanupPreview.count === 1 ? '' : 's'} ({formatBytes(cleanupPreview.total_size_bytes)})</>}
              </button>
            )}
          </div>

          {cleanupBusy && cleanupProgress && (
            <p className="backup-cleanup-progress" role="status">
              <span className="spinner" /> {cleanupProgress}
            </p>
          )}

          {cleanupPreview && (
            cleanupPreview.count === 0
              ? <p className="muted">No backups older than {cleanupDays} days.</p>
              : <div className="backup-cleanup-preview">
                  <p>
                    <b>{cleanupPreview.count}</b> backup{cleanupPreview.count === 1 ? '' : 's'} selected
                    {' · '}<b>{formatBytes(cleanupPreview.total_size_bytes)}</b> total
                    {cleanupPreview.will_keep_latest_verified && <span className="muted"> · latest verified backup will be kept</span>}
                  </p>
                  <table className="report-table backup-cleanup-table">
                    <thead>
                      <tr>
                        <th>Backup file</th>
                        <th>Created</th>
                        <th>Size</th>
                        <th>Google Drive</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cleanupPreview.candidates.map((candidate) => (
                        <tr key={candidate.backup_id}>
                          <td title={candidate.filename}>{candidate.filename}</td>
                          <td>{formatZonedDateTime(candidate.created_at)}</td>
                          <td>{formatBytes(candidate.size_bytes)}</td>
                          <td>{candidate.remote_queued ? 'Queued / uploaded' : 'Local only'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
          )}
        </div>
      </details>
    )}

    {isAdmin && (
      <div style={{ marginTop: 'var(--space-4)' }}>
        <BackupSettings onSaved={load} />
      </div>
    )}

    {showPitr && <PitrRestoreDialog onClose={() => setShowPitr(false)} />}
  </section>;
}
