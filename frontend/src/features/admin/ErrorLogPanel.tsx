/**
 * Admin crash-report console (Chunk 20).
 *
 * Reads the server's error_logs table, shows unresolved counts, filters,
 * full stack/context detail, and the resolve / bulk-resolve / cleanup flows.
 * Visible only to admins (nav item is adminOnly and every API is ADMIN_PANEL).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';

export type ErrorSource = 'FRONTEND' | 'BACKEND';
export type ErrorSeverity = 'ERROR' | 'FATAL' | 'WARN' | 'INFO';

export type ErrorLogOut = {
  id: string;
  branch_id: string | null;
  occurred_at: string;
  source: ErrorSource;
  severity: ErrorSeverity;
  error_type: string | null;
  message: string;
  stack_trace: string | null;
  context_json: Record<string, unknown> | null;
  request_id: string | null;
  user_id: string | null;
  user_display_name: string | null;
  resolved: boolean;
  resolved_at: string | null;
  resolved_by: string | null;
  resolved_by_name: string | null;
  resolution_note: string | null;
};

type ErrorLogList = { total: number; limit: number; offset: number; items: ErrorLogOut[] };
type ErrorLogStats = {
  total_unresolved: number;
  last_24h: number;
  last_7d: number;
  by_source: Record<string, number>;
  by_severity: Record<string, number>;
};

type Filters = {
  source: '' | ErrorSource;
  severity: '' | ErrorSeverity;
  resolved: 'false' | 'true' | 'all';
  from: string;
  to: string;
};

const PAGE_SIZE = 50;

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return iso;
  const diff = Math.max(0, Date.now() - then);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(iso).toLocaleDateString();
}

function severityClass(severity: ErrorSeverity): string {
  if (severity === 'FATAL') return 'status-badge status-fatal';
  if (severity === 'ERROR') return 'status-badge status-danger';
  if (severity === 'INFO') return 'status-badge status-info';
  return 'status-badge status-warning';
}

function sourceClass(source: ErrorSource): string {
  return source === 'BACKEND'
    ? 'error-source-badge error-source-backend'
    : 'error-source-badge error-source-frontend';
}

type ErrorGroup = {
  key: string;
  latest: ErrorLogOut;
  rows: ErrorLogOut[];
};

function groupErrorRows(rows: ErrorLogOut[]): ErrorGroup[] {
  const map = new Map<string, ErrorLogOut[]>();
  for (const row of rows) {
    const key = `${row.source}|${row.error_type ?? ''}|${row.message}`;
    const existing = map.get(key);
    if (existing) existing.push(row);
    else map.set(key, [row]);
  }
  return Array.from(map.entries()).map(([key, groupRows]) => ({
    key,
    latest: groupRows[0],
    rows: groupRows,
  }));
}

function truncate(value: string, max = 110): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

export function ErrorLogPanel({ onError }: { onError: (message: string) => void }) {
  const [stats, setStats] = useState<ErrorLogStats | null>(null);
  const [items, setItems] = useState<ErrorLogOut[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<ErrorLogOut | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [detailError, setDetailError] = useState('');
  const [filters, setFilters] = useState<Filters>({
    source: '',
    severity: '',
    resolved: 'false',
    from: '',
    to: '',
  });
  const modal = useModal();
  const requestSeq = useRef(0);

  const buildQuery = useCallback(
    (nextOffset: number) => {
      const params = new URLSearchParams();
      params.set('resolved', filters.resolved);
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(nextOffset));
      if (filters.source) params.set('source', filters.source);
      if (filters.severity) params.set('severity', filters.severity);
      if (filters.from) params.set('from', new Date(filters.from).toISOString());
      if (filters.to) params.set('to', new Date(filters.to).toISOString());
      return params.toString();
    },
    [filters],
  );

  const load = useCallback(
    async (nextOffset = 0, append = false) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      try {
        const [nextStats, list] = await Promise.all([
          api<ErrorLogStats>('/admin/error-logs/stats'),
          api<ErrorLogList>(`/admin/error-logs?${buildQuery(nextOffset)}`),
        ]);
        if (seq !== requestSeq.current) return;
        setStats(nextStats);
        setTotal(list.total);
        setOffset(nextOffset);
        setItems((current) => (append ? [...current, ...list.items] : list.items));
        if (!append) setSelected([]);
      } catch (err) {
        if (seq === requestSeq.current) onError((err as Error).message);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [buildQuery, onError],
  );

  useEffect(() => {
    void load(0, false);
  }, [load]);

  async function openDetail(id: string) {
    setDetailLoading(true);
    setDetailError('');
    try {
      const row = await api<ErrorLogOut>(`/admin/error-logs/${id}`);
      setDetail(row);
      setNote(row.resolution_note || '');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }

  const groups = useMemo(() => groupErrorRows(items), [items]);

  function toggleGroupExpand(key: string) {
    setExpandedGroups((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  function toggleGroupSelected(rows: ErrorLogOut[]) {
    const ids = rows.map((row) => row.id);
    setSelected((current) => {
      const allSelected = ids.every((id) => current.includes(id));
      if (allSelected) return current.filter((id) => !ids.includes(id));
      return Array.from(new Set([...current, ...ids]));
    });
  }

  function toggleSelected(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  function toggleAll() {
    setSelected((current) =>
      current.length === items.length ? [] : items.map((item) => item.id),
    );
  }

  async function resolveOne(row: ErrorLogOut) {
    if (!note.trim()) {
      setDetailError('A resolution note is required.');
      return;
    }
    setDetailError('');
    const adminPassword = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to resolve this error.',
      placeholder: 'Password',
      confirmText: 'Continue',
      type: 'password',
    });
    if (!adminPassword) return;
    const confirmed = await modal.confirm({
      title: 'Resolve error?',
      message: 'Mark this error as resolved? The note and your admin account are stored on the record.',
      confirmText: 'Resolve',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await api(`/admin/error-logs/${row.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ resolution_note: note.trim(), admin_password: adminPassword }),
        // Wrong re-auth password returns 401; do not treat it as session expiry.
        skipAuthLogout: true,
      });
      toast.success('Error marked resolved.');
      setDetailError('');
      setDetail(null);
      await load(0, false);
    } catch (err) {
      const message = (err as Error).message || 'Could not resolve error.';
      setDetailError(message);
      onError(message);
    } finally {
      setBusy(false);
    }
  }

  async function bulkResolve() {
    if (selected.length === 0) return;
    const noteValue = await modal.prompt({
      title: 'Resolve selected errors',
      message: `Resolution note for ${selected.length} error${selected.length === 1 ? '' : 's'} (required).`,
      placeholder: 'e.g. fixed in v0.6.3',
      confirmText: 'Continue',
    });
    if (noteValue === null) return;
    if (!noteValue.trim()) {
      onError('A resolution note is required.');
      return;
    }
    const adminPassword = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter the admin password to resolve the selected errors.',
      placeholder: 'Password',
      confirmText: 'Continue',
      type: 'password',
    });
    if (!adminPassword) return;
    const confirmed = await modal.confirm({
      title: 'Resolve selected?',
      message: `Mark ${selected.length} error${selected.length === 1 ? '' : 's'} as resolved?`,
      confirmText: 'Resolve Selected',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await api<{ requested: number; resolved_count: number }>(
        '/admin/error-logs/bulk-resolve',
        {
          method: 'POST',
          body: JSON.stringify({
            ids: selected,
            resolution_note: noteValue.trim(),
            admin_password: adminPassword,
          }),
          // Wrong re-auth password returns 401; do not treat it as session expiry.
          skipAuthLogout: true,
        },
      );
      toast.success(`${result.resolved_count} error(s) resolved.`);
      setSelected([]);
      await load(0, false);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cleanupResolved() {
    const confirmed = await modal.confirm({
      title: 'Delete old resolved errors?',
      message:
        'Permanently delete RESOLVED errors older than 30 days. Unresolved errors are never deleted. This cannot be undone.',
      confirmText: 'Delete Resolved',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await api<{ deleted: number; older_than_days: number }>(
        '/admin/error-logs/cleanup?older_than_days=30',
        { method: 'DELETE' },
      );
      toast.success(`${result.deleted} old resolved error(s) deleted.`);
      await load(0, false);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-page error-logs-page" style={{ position: 'relative' }}>
      {loading && (
        <div className="loading-overlay" aria-live="polite">
          <div style={{ display: 'grid', placeItems: 'center', gap: 8 }}>
            <span className="spinner spinner-lg" />
            <span style={{ fontSize: 'var(--text-sm)', color: 'var(--muted)' }}>Loading error logs...</span>
          </div>
        </div>
      )}

      <div className="glass panel">
        <div className="section-head">
          <div>
            <h2>Error Logs</h2>
            <p className="muted">
              Crashes and server faults captured automatically. Fix unresolved items, then clear
              old resolved history.
            </p>
          </div>
          <div className="button-row">
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load(0, false)} disabled={loading}>
              Refresh
            </button>
          </div>
        </div>
      </div>

      <div className="report-grid error-stats">
        <div className="metric metric-animated">
          <span><i><Icon name="danger-circle" size={14} /></i>Unresolved</span>
          <b>{stats?.total_unresolved ?? '-'}</b>
        </div>
        <div className="metric metric-animated">
          <span><i><Icon name="clock" size={14} /></i>Last 24 hours</span>
          <b>{stats?.last_24h ?? '-'}</b>
        </div>
        <div className="metric metric-animated">
          <span><i><Icon name="calendar" size={14} /></i>Last 7 days</span>
          <b>{stats?.last_7d ?? '-'}</b>
        </div>
        <div className="metric metric-animated">
          <span><i><Icon name="monitor" size={14} /></i>Frontend</span>
          <b>{stats?.by_source?.FRONTEND ?? 0}</b>
        </div>
        <div className="metric metric-animated">
          <span><i><Icon name="database-upload" size={14} /></i>Backend</span>
          <b>{stats?.by_source?.BACKEND ?? 0}</b>
        </div>
        <div className="metric metric-animated">
          <span><i><Icon name="warning-triangle" size={14} /></i>Fatal</span>
          <b>{stats?.by_severity?.FATAL ?? 0}</b>
        </div>
      </div>

      <div className="glass panel">
        <div className="error-filter-bar">
          <label>
            <span>Source</span>
            <select
              value={filters.source}
              onChange={(e) =>
                setFilters((current) => ({ ...current, source: e.target.value as Filters['source'] }))
              }
            >
              <option value="">All sources</option>
              <option value="FRONTEND">Frontend</option>
              <option value="BACKEND">Backend</option>
            </select>
          </label>
          <label>
            <span>Severity</span>
            <select
              value={filters.severity}
              onChange={(e) =>
                setFilters((current) => ({
                  ...current,
                  severity: e.target.value as Filters['severity'],
                }))
              }
            >
              <option value="">All severities</option>
              <option value="ERROR">Error</option>
              <option value="FATAL">Fatal</option>
              <option value="WARN">Warning</option>
              <option value="INFO">Info</option>
            </select>
          </label>
          <label>
            <span>Status</span>
            <select
              value={filters.resolved}
              onChange={(e) =>
                setFilters((current) => ({
                  ...current,
                  resolved: e.target.value as Filters['resolved'],
                }))
              }
            >
              <option value="false">Unresolved</option>
              <option value="true">Resolved</option>
              <option value="all">All</option>
            </select>
          </label>
          <label>
            <span>From</span>
            <input
              type="date"
              value={filters.from}
              onChange={(e) => setFilters((current) => ({ ...current, from: e.target.value }))}
            />
          </label>
          <label>
            <span>To</span>
            <input
              type="date"
              value={filters.to}
              onChange={(e) => setFilters((current) => ({ ...current, to: e.target.value }))}
            />
          </label>
        </div>

        <div className="error-log-actions">
          <span className="muted">
            {total} error{total === 1 ? '' : 's'} | {selected.length} selected
          </span>
          <div className="button-row">
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={selected.length === 0 || busy}
              onClick={() => void bulkResolve()}
            >
              Resolve Selected
            </button>
            <button
              type="button"
              className="btn-ghost-danger btn-sm"
              disabled={busy}
              onClick={() => void cleanupResolved()}
            >
              Delete Resolved Older than 30d
            </button>
          </div>
        </div>

        {items.length === 0 && !loading ? (
          <div
            className="empty-state"
            style={{ padding: '1.5rem', textAlign: 'center', display: 'grid', gap: '0.35rem', justifyItems: 'center' }}
          >
            <b>No error logs match these filters</b>{' '}
            <span>Nothing to fix - or try All and a wider date range.</span>
          </div>
        ) : (
          <div className="report-table-wrap">
            <table className="report-table error-log-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all visible errors"
                      checked={items.length > 0 && selected.length === items.length}
                      onChange={toggleAll}
                    />
                  </th>
                  <th>Occurred</th>
                  <th>Source</th>
                  <th>Severity</th>
                  <th>Type</th>
                  <th>Message</th>
                  <th>User</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => {
                  const row = group.latest;
                  const isMulti = group.rows.length > 1;
                  const isExpanded = isMulti && expandedGroups.includes(group.key);
                  const allInGroupSelected = group.rows.every((r) => selected.includes(r.id));
                  return (
                    <Fragment key={group.key}>
                      <tr
                        className={row.resolved ? 'error-row-resolved' : undefined}
                        onClick={() => (isMulti ? toggleGroupExpand(group.key) : void openDetail(row.id))}
                      >
                        <td onClick={(event) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={isMulti ? `Select ${group.rows.length} grouped errors` : `Select error ${row.id}`}
                            checked={allInGroupSelected}
                            onChange={() => (isMulti ? toggleGroupSelected(group.rows) : toggleSelected(row.id))}
                          />
                        </td>
                        <td title={new Date(row.occurred_at).toLocaleString()}>
                          {relativeTime(row.occurred_at)}
                        </td>
                        <td>
                          <span className={sourceClass(row.source)}>{row.source}</span>
                        </td>
                        <td>
                          <span className={severityClass(row.severity)}>{row.severity}</span>
                        </td>
                        <td>{row.error_type || '-'}</td>
                        <td className="error-message-cell" title={row.message}>
                          <span className="error-message-wrap">
                            {isMulti && (
                              <span className="error-count-badge" title={`${group.rows.length} occurrences`}>
                                {group.rows.length}x
                              </span>
                            )}
                            <span>{truncate(row.message)}</span>
                          </span>
                        </td>
                        <td>{row.user_display_name || '-'}</td>
                        <td onClick={(event) => event.stopPropagation()}>
                          <div className="button-row" style={{ flexWrap: 'nowrap' }}>
                            {isMulti && (
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                aria-expanded={isExpanded}
                                onClick={() => toggleGroupExpand(group.key)}
                              >
                                {isExpanded ? 'Hide' : 'Expand'}
                              </button>
                            )}
                            <button type="button" className="btn-ghost btn-sm" onClick={() => void openDetail(row.id)}>
                              View
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && group.rows.map((occurrence) => (
                        <tr
                          key={occurrence.id}
                          className={`error-row-child${occurrence.resolved ? ' error-row-resolved' : ''}`}
                          onClick={() => void openDetail(occurrence.id)}
                        >
                          <td onClick={(event) => event.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select error ${occurrence.id}`}
                              checked={selected.includes(occurrence.id)}
                              onChange={() => toggleSelected(occurrence.id)}
                            />
                          </td>
                          <td title={new Date(occurrence.occurred_at).toLocaleString()}>
                            {relativeTime(occurrence.occurred_at)}
                          </td>
                          <td><span className={sourceClass(occurrence.source)}>{occurrence.source}</span></td>
                          <td><span className={severityClass(occurrence.severity)}>{occurrence.severity}</span></td>
                          <td>{occurrence.error_type || '-'}</td>
                          <td className="error-message-cell" title={occurrence.message}>
                            {truncate(occurrence.message)}
                          </td>
                          <td>{occurrence.user_display_name || '-'}</td>
                          <td onClick={(event) => event.stopPropagation()}>
                            <button type="button" className="btn-ghost btn-sm" onClick={() => void openDetail(occurrence.id)}>
                              View
                            </button>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {items.length < total && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={loading}
              onClick={() => void load(offset + PAGE_SIZE, true)}
            >
              Load more ({total - items.length} remaining)
            </button>
          </div>
        )}
      </div>

      {detailLoading && (
        <div className="loading-overlay" aria-live="polite">
          <span className="spinner spinner-lg" />
        </div>
      )}

      {detail && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Error detail"
          onClick={() => setDetail(null)}
        >
          <div
            className="modal-card error-detail-card"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h3>Error detail</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close"
                onClick={() => setDetail(null)}
              >
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="error-detail-meta">
                <span><b>Occurred</b>{new Date(detail.occurred_at).toLocaleString()}</span>
                <span><b>Source</b>{detail.source}</span>
                <span><b>Severity</b>{detail.severity}</span>
                <span><b>Type</b>{detail.error_type || '-'}</span>
                <span><b>User</b>{detail.user_display_name || '-'}</span>
                <span><b>Request</b>{detail.request_id || '-'}</span>
              </div>

              <div>
                <h4 style={{ margin: '0 0 6px' }}>Message</h4>
                <pre className="error-pre">{detail.message}</pre>
              </div>

              {detail.stack_trace && (
                <div>
                  <h4 style={{ margin: '0 0 6px' }}>Stack trace</h4>
                  <pre className="error-pre error-stack">{detail.stack_trace}</pre>
                </div>
              )}

              {detail.context_json && (
                <div>
                  <h4 style={{ margin: '0 0 6px' }}>Context (redacted)</h4>
                  <pre className="error-pre">{JSON.stringify(detail.context_json, null, 2)}</pre>
                </div>
              )}

              {detail.resolved ? (
                <div className="success-banner">
                  Resolved {detail.resolved_at ? new Date(detail.resolved_at).toLocaleString() : ''}
                  {detail.resolved_by_name ? ` by ${detail.resolved_by_name}` : ''}
                  {detail.resolution_note ? ` - ${detail.resolution_note}` : ''}
                  <div style={{ marginTop: 10 }}>
                    <button type="button" className="btn-secondary" onClick={() => setDetail(null)}>
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <label className="wide-field">
                    <span>Resolution note (required)</span>
                    <textarea
                      value={note}
                      placeholder="What was the cause and what fixed it?"
                      onChange={(e) => {
                        setNote(e.target.value);
                        if (detailError) setDetailError('');
                      }}
                    />
                  </label>
                  {detailError && (
                    <div className="error-banner" role="alert">
                      <span>{detailError}</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button type="button" className="btn-secondary" onClick={() => setDetail(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || !note.trim()}
                      onClick={() => void resolveOne(detail)}
                    >
                      {busy ? 'Resolving...' : 'Resolve'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
