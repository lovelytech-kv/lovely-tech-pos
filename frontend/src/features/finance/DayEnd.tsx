import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { formatDateTimeLocal, todayLocal } from '../../utils/date';
import { formatCurrency } from '../../services/money';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { useModal } from '../../ui/modals';
import { notifyCashChanged } from '../../lib/cashEvents';
import { toast } from '../../ui/toast';

const DAY_STATUS_LABELS: Record<string, string> = {
  NOT_STARTED: 'Not Started',
  OPEN: 'Open',
  SHIFT_ENDED: 'Shift Ended',
  CLOSED: 'Closed',
};

function formatDayStatus(raw?: string | null): string {
  const key = String(raw || 'NOT_STARTED').trim().toUpperCase();
  if (DAY_STATUS_LABELS[key]) return DAY_STATUS_LABELS[key];
  return key.toLowerCase().replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function dayStatusBadgeClass(raw?: string | null): string {
  const key = String(raw || 'NOT_STARTED').trim().toUpperCase();
  if (key === 'OPEN') return 'status-badge status-success';
  if (key === 'SHIFT_ENDED') return 'status-badge status-warning';
  if (key === 'CLOSED') return 'status-badge status-info';
  return 'status-badge status-neutral';
}

function drillBadgeClass(status?: string | null): string {
  const key = String(status || '').trim().toUpperCase();
  if (key === 'PASS' || key === 'OK' || key === 'PASSED') return 'status-badge status-success';
  if (key === 'FAIL' || key === 'FAILED' || key === 'ERROR') return 'status-badge status-danger';
  return 'status-badge status-info';
}

function formatDrillStatusLabel(status?: string | null): string {
  const key = String(status || '').trim().toUpperCase();
  if (!key || key === 'NEVER') return 'Never run';
  if (key === 'PASS' || key === 'OK' || key === 'PASSED') return 'Pass';
  if (key === 'FAIL' || key === 'FAILED') return 'Fail';
  return key.charAt(0) + key.slice(1).toLowerCase();
}

const DENOMS = [5000, 2000, 1000, 500, 100, 50, 20] as const;

function DenominationGrid({
  prefix,
  values,
  onChange,
}: {
  prefix: string;
  values: Record<string, string>;
  onChange: (denom: number, value: string) => void;
}) {
  return (
    <div className="denomination-grid day-denom-grid">
      {DENOMS.map((d) => {
        const raw = values[String(d)] || '';
        const count = Number(raw || 0);
        const subtotal = d * (Number.isFinite(count) ? count : 0);
        return (
          <label key={`${prefix}-${d}`} className="denom-row">
            <span className="denom-label">Rs. {d.toLocaleString('en-US')}</span>
            <span className="denom-mul" aria-hidden="true">×</span>
            <input
              {...intInputProps(raw, (v) => onChange(d, v), 0)}
              placeholder="0"
              aria-label={`Rs. ${d} count`}
            />
            <span className={`denom-subtotal${count > 0 ? ' has-value' : ''}`}>
              {count > 0 ? formatCurrency(subtotal) : '—'}
            </span>
          </label>
        );
      })}
    </div>
  );
}

const today = () => todayLocal();
type Props = { isAdmin?: boolean; onError?: (message: string) => void };

export function DayEnd({ isAdmin = false, onError }: Props) {
  const [status, setStatus] = useState<any>(null);
  const [backup, setBackup] = useState<any>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState('');
  const [openingDenoms, setOpeningDenoms] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [cashIn, setCashIn] = useState('');
  const [cashInNote, setCashInNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');
  const [drillBusy, setDrillBusy] = useState(false);
  const [drillError, setDrillError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [cashCountStarted, setCashCountStarted] = useState(false);
  const [correctionCash, setCorrectionCash] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionDenoms, setCorrectionDenoms] = useState<Record<string, string>>({});
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const modal = useModal();

  const counted = useMemo(() => DENOMS.reduce((sum, d) => sum + d * Number(counts[String(d)] || 0), 0), [counts]);
  const openingCounted = useMemo(() => DENOMS.reduce((sum, d) => sum + d * Number(openingDenoms[String(d)] || 0), 0), [openingDenoms]);
  const correctionCounted = useMemo(() => DENOMS.reduce((sum, d) => sum + d * Number(correctionDenoms[String(d)] || 0), 0), [correctionDenoms]);

  async function load() {
    setLoading(true);
    try {
      const [day, back] = await Promise.all([api('/day/status'), api('/backup/status')]);
      setStatus(day);
      setBackup(back);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  function setDenom(target: 'open' | 'actual', d: number, value: string) {
    const clean = value.replace(/[^0-9]/g, '');
    if (target === 'open') setOpeningDenoms((prev) => ({ ...prev, [String(d)]: clean }));
    else {
      setCashCountStarted(true);
      setCounts((prev) => ({ ...prev, [String(d)]: clean }));
    }
  }

  async function startDay() {
    if (busy) return;
    const openingCash = opening || String(openingCounted);
    if (Number(openingCash) < 0) return onError?.('Opening cash cannot be negative.');
    if (Math.abs(Number(openingCash) - openingCounted) > 0.0001) return onError?.('Opening cash must equal the denomination total.');
    try {
      setBusy(true);
      await api('/day/start', {
        method: 'POST',
        body: JSON.stringify({
          business_date: today(),
          opening_cash: openingCash,
          denominations: Object.fromEntries(DENOMS.map((d) => [String(d), Number(openingDenoms[String(d)] || 0)])),
        }),
      });
      notifyCashChanged();
      toast.success('Business day started.');
      setOpening('');
      setOpeningDenoms({});
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function closeAfterBackup(path: string, body: unknown, what: string) {
    try {
      for (;;) {
        const r: any = await api(path, { method: 'POST', body: JSON.stringify(body) });
        if (r?.backup_status !== 'RUNNING') return r;
        if (!alive.current) return null;
        setBackupMsg(`Backing up before ${what}… attempt ${r.attempt || 1} of ${r.max_attempts || '?'}${r.step ? ` (${r.step})` : ''}. ${what} will complete automatically once the backup is verified.`);
        await new Promise((res) => setTimeout(res, 3000));
      }
    } finally {
      if (alive.current) setBackupMsg('');
    }
  }

  async function shiftEnd() {
    if (!status?.day_session_id || busy) return;
    if (!isAdmin && !cashCountStarted) {
      return onError?.('Enter the physical cash drawer count before Shift End. Zero cash is allowed if intentionally counted.');
    }
    try {
      setBusy(true);
      const body: Record<string, unknown> = {
        start: status.business_date,
        end: status.business_date,
      };
      if (cashCountStarted) {
        body.actual_cash = String(counted);
        body.denominations = Object.fromEntries(DENOMS.map((d) => [String(d), Number(counts[String(d)] || 0)]));
      }
      await closeAfterBackup('/day/shift-end', body, 'Shift End');
      notifyCashChanged();
      toast.success('Shift ended.');
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function continueBusiness() {
    if (!isAdmin || !status?.business_date || busy) return;
    try {
      setBusy(true);
      await api('/day/continue', { method: 'POST', body: JSON.stringify({ start: status.business_date, end: status.business_date }) });
      toast.success('Business day continued.');
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addCashIn() {
    if (!cashIn || busy) return;
    if (Number(cashIn) <= 0) return onError?.('Cash-in amount must be greater than zero.');
    try {
      setBusy(true);
      await api('/day/cash-in', {
        method: 'POST',
        body: JSON.stringify({ amount: cashIn, note: cashInNote.trim() || 'POS cash-in' }),
      });
      notifyCashChanged();
      toast.success(`Cash in recorded: Rs. ${Number(cashIn).toFixed(2)}`);
      setCashIn('');
      setCashInNote('');
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function dayEnd() {
    if (!status?.day_session_id || busy) return;
    if (!isAdmin && !cashCountStarted) {
      return onError?.('Enter the physical cash denominations before Day End. Zero cash is allowed if intentionally counted.');
    }
    try {
      setBusy(true);
      const body: Record<string, unknown> = {
        actual_cash: cashCountStarted ? String(counted) : null,
        denominations: cashCountStarted
          ? Object.fromEntries(DENOMS.map((d) => [String(d), Number(counts[String(d)] || 0)]))
          : null,
        reason: reason.trim() || null,
        note: note.trim() || null,
        version: status.version,
      };
      const done = await closeAfterBackup(`/day/${status.day_session_id}/end`, body, 'Day End');
      if (!done) return;
      notifyCashChanged();
      toast.success('Day End completed.');
      setCounts({});
      setCashCountStarted(false);
      setReason('');
      setNote('');
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function correctOpening() {
    if (!isAdmin || !status?.day_session_id || busy) return;
    if (!correctionCash || Number(correctionCash) < 0 || Math.abs(correctionCounted - Number(correctionCash)) > 0.0001) {
      return onError?.('Opening cash must equal the denomination total.');
    }
    if (!correctionReason.trim()) return onError?.('Opening correction reason is required.');
    if (status.version == null) return onError?.('Day version is missing; refresh before correcting opening cash.');
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to correct opening cash',
      placeholder: 'Password',
      confirmText: 'Correct',
      type: 'password',
    });
    if (!password) return;
    try {
      setBusy(true);
      await api(`/day/opening-correction?admin_password=${encodeURIComponent(password)}`, {
        method: 'POST',
        body: JSON.stringify({
          day_session_id: status.day_session_id,
          opening_cash: correctionCash,
          denominations: Object.fromEntries(DENOMS.map((d) => [String(d), Number(correctionDenoms[String(d)] || 0)])),
          reason: correctionReason.trim(),
          version: status.version,
        }),
      });
      notifyCashChanged();
      toast.success('Opening cash corrected (audited).');
      setCorrectionCash('');
      setCorrectionReason('');
      setCorrectionDenoms({});
      setCorrectionOpen(false);
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reopen() {
    if (!isAdmin || !status?.business_date || busy) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to reopen the closed business day',
      placeholder: 'Password',
      confirmText: 'Reopen',
      type: 'password',
    });
    if (!password) return;
    try {
      setBusy(true);
      await api(`/day/reopen?admin_password=${encodeURIComponent(password)}`, {
        method: 'POST',
        body: JSON.stringify({ start: status.business_date, end: status.business_date }),
      });
      notifyCashChanged();
      toast.success('Business day reopened.');
      await load();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runRestoreDrill() {
    if (!isAdmin || drillBusy) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to run the backup restore drill.',
      placeholder: 'Password',
      confirmText: 'Run drill',
      type: 'password',
    });
    if (!password) return;
    setDrillBusy(true);
    setDrillError('');
    try {
      const result = await api<{ ok: boolean; status: string; elapsed_seconds?: number; failure_reason?: string | null; log_excerpt?: string | null }>(
        `/backup/run-drill?admin_password=${encodeURIComponent(password)}`,
        { method: 'POST' },
      );
      if (result.ok) {
        toast.success(`Restore drill passed (${Number(result.elapsed_seconds ?? 0).toFixed(1)}s).`);
      } else {
        const msg = result.failure_reason || 'Restore drill failed. Check PostgreSQL tools (pg_restore/psql) and Backup settings.';
        setDrillError(msg);
        toast.error(msg);
      }
      await load();
    } catch (e) {
      const msg = (e as Error).message || 'Could not run restore drill.';
      setDrillError(msg);
      onError?.(msg);
    } finally {
      setDrillBusy(false);
    }
  }

  const closed = status?.status === 'CLOSED';
  const open = Boolean(status?.day_session_id) && (status?.status === 'OPEN' || status?.status === 'SHIFT_ENDED');
  const expectedCash = Number(status?.expected_cash || 0);
  const openingCashValue = Number(status?.opening_cash || 0);
  const variance = counted - expectedCash;
  const varianceTone = Math.abs(variance) < 0.01 ? 'is-balanced' : variance > 0 ? 'is-over' : 'is-short';

  return (
    <section className="day-end-card day-v2">
      <div className="glass panel day-header-panel">
        <div className="section-head">
          <div className="day-title-block">
            <span className="eyebrow">CASH &amp; DAY</span>
            <div className="day-title-row">
              <h2>Cash / Day</h2>
              <span className={dayStatusBadgeClass(status?.status)}>{formatDayStatus(status?.status)}</span>
            </div>
            <p className="muted">Physical cash drawer lifecycle — Day Start, Cash In, Shift End, and Day End.</p>
          </div>
          <div className="button-row">
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>
              <Icon name="refresh" size={14} /> {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="day-kpi-grid">
          <div className="day-kpi-card">
            <span className="day-kpi-label">Business Date</span>
            <b className="day-kpi-value">{status?.business_date || today()}</b>
          </div>
          <div className="day-kpi-card day-kpi-card--primary">
            <span className="day-kpi-label">Expected Cash</span>
            <b className="day-kpi-value">{formatCurrency(expectedCash)}</b>
          </div>
          <div className="day-kpi-card">
            <span className="day-kpi-label">{open ? 'Opening Cash' : 'Cash in Hand'}</span>
            <b className="day-kpi-value">{formatCurrency(open ? openingCashValue : counted)}</b>
          </div>
          <div className={`day-kpi-card${cashCountStarted ? ` day-kpi-card--variance ${varianceTone}` : ''}`}>
            <span className="day-kpi-label">{cashCountStarted ? 'Variance (Counted − Expected)' : 'Counted Cash'}</span>
            <b className="day-kpi-value">
              {cashCountStarted
                ? `${variance > 0 ? '+' : ''}${formatCurrency(variance)}`
                : 'Not counted'}
            </b>
          </div>
          <div className="day-kpi-card">
            <span className="day-kpi-label">Backup</span>
            <b className="day-kpi-value day-kpi-value--sm">{backup?.status || '—'}</b>
            {backup?.last_backup_time && (
              <small className="muted">{formatDateTimeLocal(backup.last_backup_time)}</small>
            )}
          </div>
        </div>

        <div className="day-drill-row">
          <div className="day-drill-meta">
            <span className="day-drill-label">Last restore drill</span>
            <span className={drillBadgeClass(backup?.last_drill?.status)}>
              {formatDrillStatusLabel(backup?.last_drill?.status)}
            </span>
            {backup?.last_drill?.status && backup.last_drill.status !== 'NEVER' && (
              <span className="muted">
                {formatDateTimeLocal(backup.last_drill.timestamp)}
                {backup.last_drill.duration_seconds != null ? ` (${Number(backup.last_drill.duration_seconds).toFixed(1)}s)` : ''}
              </span>
            )}
            <span
              className="restore-drill-info"
              title="Restore Drill tests if your backup can be safely restored without touching live data."
              aria-label="Restore Drill tests if your backup can be safely restored without touching live data."
            >
              <Icon name="info-circle" size={14} />
            </span>
          </div>
          {isAdmin && (
            <button type="button" className="btn-secondary btn-sm" disabled={drillBusy} onClick={() => void runRestoreDrill()}>
              {drillBusy ? 'Running drill…' : 'Run drill'}
            </button>
          )}
          {drillError && <p className="day-drill-error" role="alert">{drillError}</p>}
        </div>
      </div>

      {backupMsg && (
        <div className="glass panel day-backup-banner" role="status" aria-live="polite">
          <Icon name="hourglass" size={16} /> <b>{backupMsg}</b>
        </div>
      )}

      {!status?.day_session_id && (
        <div className="glass panel day-section-panel">
          <div className="section-head">
            <div>
              <h3>Day Start</h3>
              <p className="muted">Count opening cash by denomination to open today&apos;s drawer.</p>
            </div>
            <div className="day-total-chip">
              <span>Denomination Total</span>
              <strong>{formatCurrency(openingCounted)}</strong>
            </div>
          </div>

          <div className="day-inline-field">
            <label>Opening Cash
              <input {...moneyInputProps(opening, setOpening)} placeholder={openingCounted.toFixed(2)} />
            </label>
            {opening && Math.abs(Number(opening) - openingCounted) > 0.0001 && (
              <small className="item-field-error">Must match denomination total ({formatCurrency(openingCounted)}).</small>
            )}
          </div>

          <DenominationGrid prefix="open" values={openingDenoms} onChange={(d, v) => setDenom('open', d, v)} />

          <div className="day-action-bar">
            <button type="button" className="btn-ghost btn-sm" disabled={busy || openingCounted === 0} onClick={() => setOpening(String(openingCounted))}>
              Match total
            </button>
            <button type="button" className="btn-primary btn-md" disabled={busy} onClick={() => void startDay()}>
              {busy ? 'Starting…' : 'Start Day'}
            </button>
          </div>
        </div>
      )}

      {open && (
        <div className="day-workspace-grid">
          <div className="glass panel day-section-panel day-count-panel">
            <div className="section-head">
              <div>
                <h3>Physical Cash Count</h3>
                <p className="muted">Enter notes in the drawer to preview variance before closing.</p>
              </div>
              <div className="day-total-chip">
                <span>Actual Cash</span>
                <strong>{formatCurrency(counted)}</strong>
              </div>
            </div>

            <DenominationGrid prefix="actual" values={counts} onChange={(d, v) => setDenom('actual', d, v)} />

            <div className={`day-variance-bar ${cashCountStarted ? varianceTone : ''}`}>
              <div>
                <span>Expected Cash</span>
                <b>{formatCurrency(expectedCash)}</b>
              </div>
              <div>
                <span>Actual Cash</span>
                <b>{formatCurrency(counted)}</b>
              </div>
              <div>
                <span>Difference</span>
                <b>{cashCountStarted ? `${variance > 0 ? '+' : ''}${formatCurrency(variance)}` : '—'}</b>
              </div>
            </div>

            <div className="day-closing-fields">
              <label className="wide-field">Day End Reason (optional)
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional note explaining any difference or closing summary" rows={2} />
              </label>
              <label className="wide-field">Optional Note
                <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional handover note" rows={2} />
              </label>
            </div>

            {isAdmin && !cashCountStarted && (
              <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 'var(--space-2)' }}>
                Admin can complete Day End without counting cash. Enter denominations only if you want to record variance.
              </p>
            )}
            {!isAdmin && !cashCountStarted && (
              <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 'var(--space-2)' }}>
                Drawer cash count is required for cashier Shift End and Day End.
              </p>
            )}

            <div className="form-actions day-action-bar">
              {status?.status === 'OPEN' && (
                <button type="button" className="btn-secondary btn-md" disabled={busy || (!isAdmin && !cashCountStarted)} onClick={() => void shiftEnd()}>
                  Cashier Shift End
                </button>
              )}
              <button type="button" className="btn-primary btn-md" disabled={busy || (!isAdmin && !cashCountStarted)} onClick={() => void dayEnd()}>
                {busy ? 'Closing…' : 'Complete Day End'}
              </button>
            </div>
          </div>

          <aside className="day-side-stack">
            <div className="glass panel day-section-panel">
              <div className="section-head">
                <div>
                  <h3>Other Cash In</h3>
                  <p className="muted">Record non-sale cash added to the drawer during business.</p>
                </div>
              </div>
              <div className="day-side-form">
                <label>Amount
                  <input {...moneyInputProps(cashIn, setCashIn)} placeholder="0.00" aria-label="Other Cash In amount" />
                </label>
                <label>Note (optional)
                  <input value={cashInNote} onChange={(e) => setCashInNote(e.target.value)} placeholder="POS cash-in" maxLength={200} />
                </label>
                <button type="button" className="btn-secondary btn-md" disabled={busy || !cashIn} onClick={() => void addCashIn()}>
                  Add Cash In
                </button>
              </div>
            </div>

            {status?.status === 'SHIFT_ENDED' && isAdmin && (
              <div className="glass panel day-section-panel day-admin-highlight">
                <h3>Continue Today Business</h3>
                <p className="muted">Admin can continue the same business day within the allowed window.</p>
                <button type="button" className="btn-primary btn-md" disabled={busy} onClick={() => void continueBusiness()}>
                  Continue Today Business
                </button>
              </div>
            )}

            {isAdmin && (
              <div className="glass panel day-section-panel">
                <div className="section-head">
                  <div>
                    <h3>Opening Cash Correction</h3>
                    <p className="muted">Admin-only, re-authenticated and audited.</p>
                  </div>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setCorrectionOpen((v) => !v)}>
                    {correctionOpen ? 'Hide' : 'Edit'}
                  </button>
                </div>
                {correctionOpen && (
                  <div className="day-side-form">
                    <label>Correct Opening Cash
                      <input {...moneyInputProps(correctionCash, setCorrectionCash)} placeholder="Correct opening cash" />
                    </label>
                    <label>Correction Reason
                      <input placeholder="Correction reason" value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} />
                    </label>
                    <DenominationGrid
                      prefix="correct"
                      values={correctionDenoms}
                      onChange={(d, v) => setCorrectionDenoms((prev) => ({ ...prev, [String(d)]: v.replace(/[^0-9]/g, '') }))}
                    />
                    <div className="cash-total-box">
                      <span>Corrected denomination total</span>
                      <strong>{formatCurrency(correctionCounted)}</strong>
                    </div>
                    <button
                      type="button"
                      className="btn-primary btn-md"
                      disabled={busy || !correctionCash || !correctionReason.trim()}
                      onClick={() => void correctOpening()}
                    >
                      Correct Opening Cash
                    </button>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {closed && (
        <div className="glass panel day-section-panel day-closed-panel">
          <div>
            <h3>Business day is closed</h3>
            <p className="muted">
              {isAdmin
                ? 'Reopening is a critical Admin action and requires re-authentication.'
                : 'Contact an Admin if today needs to be reopened.'}
            </p>
          </div>
          {isAdmin && (
            <button type="button" className="btn-danger btn-md" disabled={busy} onClick={() => void reopen()}>
              Reopen Closed Day
            </button>
          )}
        </div>
      )}
    </section>
  );
}
