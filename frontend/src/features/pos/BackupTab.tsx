import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { PitrRestoreDialog } from './PitrRestoreDialog';
import {
  formatZonedDateTime,
  gdriveBadge,
  isRetryableUpload,
  localBadge,
  relativeTime,
  type BackupPointRow,
  type BackupStatusPlus,
  type DrillStatus,
  type GDriveStatusOut,
} from '../backup/backupStatus';

export function BackupTab({ onError, onNavigate }: {
  onError: (message: string) => void;
  onNavigate?: (key: string) => void;
}) {
  const modal = useModal();
  const [rows, setRows] = useState<BackupPointRow[]>([]);
  const [statusPlus, setStatusPlus] = useState<BackupStatusPlus | null>(null);
  const [gdrive, setGdrive] = useState<GDriveStatusOut | null>(null);
  const [gdriveError, setGdriveError] = useState('');
  const [busy, setBusy] = useState(false);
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
    try {
      await api(`/backup/sync/${id}`, { method: 'POST' });
      await load();
    } catch (exc) {
      onError((exc as Error).message);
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
        { method: 'POST' },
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
        { method: 'POST' },
      );
      toast.success(`${result.count_reset} upload${result.count_reset === 1 ? '' : 's'} queued for retry`);
      await load();
    } catch (exc) {
      onError((exc as Error).message);
    } finally {
      setBulkRetrying(false);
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
            Not configured. {onNavigate && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => onNavigate('Settings')}>
                Open Settings
              </button>
            )}
          </p>
        ) : (
          <>
            <p>
              Last successful upload:{' '}
              <b>{gdrive.last_upload_success_at ? relativeTime(gdrive.last_upload_success_at) : 'never'}</b>
              {gdrive.last_upload_success_at && (
                <span className="muted"> · {formatZonedDateTime(gdrive.last_upload_success_at)}</span>
              )}
            </p>
            <small className="muted">
              Pending {gdrive.queue.pending + gdrive.queue.in_progress} · Failed {gdrive.queue.failed} · Abandoned {gdrive.queue.abandoned}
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
      <button className="btn-primary" disabled={busy || drillRunning} onClick={create}>
        {busy ? 'Creating verified backup…' : 'Create Verified PostgreSQL Backup'}
      </button>
      <button
        type="button"
        className="btn-secondary"
        disabled={drillRunning}
        onClick={runDrill}
      >
        {drillRunning
          ? <><span className="spinner" /> {drillPhase === 'backup' ? 'Creating fresh backup…' : 'Running drill…'}</>
          : <><Icon name="shield-check" size={15} /> Run Restore Drill</>}
      </button>
      <button className="btn-secondary" disabled={importBusy} onClick={() => fileRef.current?.click()}>
        {importBusy ? 'Importing…' : <><Icon name="folder" size={15} /> Import .ltbak File</>}
      </button>
      <input ref={fileRef} type="file" accept=".ltbak" style={{ display: 'none' }} onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void importFile(file);
        event.target.value = '';
      }} />
      <button className="btn-danger" onClick={() => setShowPitr(true)}>
        <Icon name="hourglass" size={15} /> Restore from Point-in-Time
      </button>
      {!!gdrive?.queue.abandoned && (
        <button type="button" className="btn-secondary" disabled={bulkRetrying} onClick={retryAllAbandoned}>
          {bulkRetrying ? <><span className="spinner" /> Retrying…</> : `Retry All Abandoned (${gdrive.queue.abandoned})`}
        </button>
      )}
      <button className="btn-ghost btn-sm" onClick={load} disabled={loading}>Refresh</button>
    </div>

    {loading && rows.length === 0 && <p className="muted"><span className="spinner" /> Loading backups…</p>}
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
                    { method: 'POST' },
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
    {showPitr && <PitrRestoreDialog onClose={() => setShowPitr(false)} />}
  </section>;
}
