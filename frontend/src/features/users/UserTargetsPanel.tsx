import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { money } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { todayLocal } from '../../utils/date';
import { toast } from '../../ui/toast';
import { useModal } from '../../ui/modals';

const today = todayLocal;

const TARGET_TYPES = [
  'SALES_AMOUNT',
  'ITEM_SALES_PROFIT',
  'REPAIR_INCOME',
  'REPAIR_PROFIT',
  'BILLS_COUNT',
  'ITEMS_SOLD_COUNT',
] as const;

const PERIOD_TYPES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;

type PeriodType = (typeof PERIOD_TYPES)[number];

type TargetUserOption = {
  user_id: string;
  username: string;
  display_name: string;
  role_code?: string;
  is_active?: boolean;
};

type TargetRecord = {
  target_id: string;
  user_id: string | null;
  user_name: string | null;
  target_type: string;
  target_value: string | number;
  period_type: string;
  period_start: string;
  period_end: string;
  version?: number;
};

type TargetProgressRow = {
  target_id: string;
  user_id?: string | null;
  user_name?: string | null;
  period_type?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  target_type: string;
  target_value: string | number | null;
  achieved: string | number | null;
  percentage: string | number | null;
};

type TargetDraft = {
  user_id: string;
  target_type: string;
  target_value: string;
  period_type: PeriodType;
  period_start: string;
  period_end: string;
};

function computePeriodBounds(period: PeriodType, baseIso: string): { start: string; end: string } {
  const base = new Date(`${baseIso || today()}T00:00:00`);
  if (Number.isNaN(base.getTime())) {
    const t = today();
    return { start: t, end: t };
  }
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (period === 'DAILY') {
    const s = fmt(base);
    return { start: s, end: s };
  }
  if (period === 'WEEKLY') {
    const dow = (base.getDay() + 6) % 7; // Monday = 0
    const start = new Date(base);
    start.setDate(base.getDate() - dow);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: fmt(start), end: fmt(end) };
  }
  if (period === 'MONTHLY') {
    const start = new Date(base.getFullYear(), base.getMonth(), 1);
    const end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
    return { start: fmt(start), end: fmt(end) };
  }
  const start = new Date(base.getFullYear(), 0, 1);
  const end = new Date(base.getFullYear(), 11, 31);
  return { start: fmt(start), end: fmt(end) };
}

function prettyType(value: string): string {
  return value.replaceAll('_', ' ');
}

function isCountMetric(value: string): boolean {
  return value === 'BILLS_COUNT' || value === 'ITEMS_SOLD_COUNT';
}

function formatMetric(targetType: string, value: string | number | null | undefined): string {
  if (value == null) return '—';
  return isCountMetric(targetType) ? String(Number(value)) : `Rs. ${money(value)}`;
}

/**
 * Chunk 43 / 16i — Modern per-user & branch-wide sales targets panel.
 * Admin-only via TARGET_MANAGE. Supports DAILY / WEEKLY / MONTHLY / YEARLY.
 */
export function UserTargetsPanel({ onError }: { onError: (message: string) => void }) {
  const modal = useModal();
  const [targets, setTargets] = useState<TargetRecord[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, TargetProgressRow>>({});
  const [targetHistory, setTargetHistory] = useState<any[]>([]);
  const [users, setUsers] = useState<TargetUserOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);
  const [filterUserId, setFilterUserId] = useState<string>('ALL');
  const [target, setTarget] = useState<TargetDraft>(() => ({
    user_id: '',
    target_type: 'SALES_AMOUNT',
    target_value: '',
    period_type: 'DAILY',
    period_start: today(),
    period_end: today(),
  }));

  async function load() {
    try {
      setLoading(true);
      const [rows, history, progressRows, userResp] = await Promise.all([
        api<TargetRecord[]>('/admin/targets'),
        api<any[]>('/reports/target-history', {
          method: 'POST',
          body: JSON.stringify({ start: '2000-01-01', end: '2100-12-31' }),
        }).catch(() => [] as any[]),
        api<TargetProgressRow[]>('/reports/target-progress', {
          method: 'POST',
          body: JSON.stringify({ start: '2000-01-01', end: '2100-12-31' }),
        }).catch(() => [] as TargetProgressRow[]),
        api<{ users?: TargetUserOption[] } | TargetUserOption[]>('/admin/users').catch(() => [] as TargetUserOption[]),
      ]);
      setTargets(Array.isArray(rows) ? rows : []);
      setTargetHistory(Array.isArray(history) ? history : []);
      const pMap: Record<string, TargetProgressRow> = {};
      for (const p of Array.isArray(progressRows) ? progressRows : []) {
        pMap[p.target_id] = p;
      }
      setProgressMap(pMap);
      const list = Array.isArray(userResp) ? userResp : (userResp?.users ?? []);
      setUsers(Array.isArray(list) ? list : []);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function changePeriodType(nextPeriod: PeriodType) {
    const bounds = computePeriodBounds(nextPeriod, target.period_start || today());
    setTarget((prev) => ({
      ...prev,
      period_type: nextPeriod,
      period_start: bounds.start,
      period_end: bounds.end,
    }));
  }

  function startEdit(row: TargetRecord) {
    setEditingId(row.target_id);
    setEditingVersion(row.version);
    setTarget({
      user_id: row.user_id ?? '',
      target_type: row.target_type,
      target_value: String(row.target_value),
      period_type: (PERIOD_TYPES.includes(row.period_type as PeriodType) ? row.period_type : 'DAILY') as PeriodType,
      period_start: row.period_start,
      period_end: row.period_end,
    });
  }

  function resetDraft() {
    setEditingId(null);
    setEditingVersion(undefined);
    setTarget({
      user_id: '',
      target_type: 'SALES_AMOUNT',
      target_value: '',
      period_type: 'DAILY',
      period_start: today(),
      period_end: today(),
    });
  }

  async function saveTarget() {
    if (!target.target_value || Number(target.target_value) <= 0) {
      return onError('Enter a target value greater than zero.');
    }
    if (target.period_end < target.period_start) {
      return onError('Period end date cannot be before start date.');
    }
    const payload = {
      user_id: target.user_id || null,
      target_type: target.target_type,
      target_value: String(target.target_value),
      period_type: target.period_type,
      period_start: target.period_start,
      period_end: target.period_end,
      ...(editingId ? { version: editingVersion } : {}),
    };
    try {
      setSaving(true);
      if (editingId) {
        await api(`/admin/targets/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        toast.success('Target updated.');
      } else {
        await api('/admin/targets', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success('Target added.');
      }
      resetDraft();
      await load();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function removeTarget(row: TargetRecord) {
    const ok = await modal.confirm({
      title: 'Delete target?',
      message: `Remove ${prettyType(row.target_type)} (${row.user_name || 'Branch-wide'}) for ${row.period_start} to ${row.period_end}?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!ok) return;
    try {
      await api(`/admin/targets/${row.target_id}`, { method: 'DELETE' });
      toast.success('Target deleted.');
      if (editingId === row.target_id) resetDraft();
      await load();
    } catch (err) {
      onError((err as Error).message);
    }
  }

  const visibleTargets = targets.filter((t) => {
    if (filterUserId === 'ALL') return true;
    if (filterUserId === 'BRANCH') return !t.user_id;
    return t.user_id === filterUserId;
  });

  return (
    <section className="glass panel targets-panel" aria-labelledby="user-targets-title">
      <div className="section-head">
        <div>
          <span className="eyebrow">USER MANAGEMENT</span>
          <h3 id="user-targets-title">Sales targets</h3>
          <p className="muted">Configure branch-wide or per-user daily, weekly, monthly and yearly targets with live achievement tracking.</p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="targets-form-card">
        <div className="targets-form-grid">
          <label>
            <span>Scope / User</span>
            <select
              value={target.user_id}
              onChange={(e) => setTarget({ ...target, user_id: e.target.value })}
              aria-label="Target user scope"
            >
              <option value="">Branch-wide (all staff)</option>
              {users.map((u) => (
                <option key={u.user_id} value={u.user_id}>
                  {u.display_name || u.username}{u.role_code ? ` (${u.role_code})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Target type</span>
            <select
              value={target.target_type}
              onChange={(e) => setTarget({ ...target, target_type: e.target.value })}
              aria-label="Target type"
            >
              {TARGET_TYPES.map((x) => <option key={x} value={x}>{prettyType(x)}</option>)}
            </select>
          </label>
          <label>
            <span>Target value</span>
            <input
              {...moneyInputProps(target.target_value, (v) => setTarget({ ...target, target_value: v }))}
              placeholder="e.g. 50000"
              aria-label="Target value"
            />
          </label>
          <label>
            <span>Period</span>
            <select
              value={target.period_type}
              onChange={(e) => changePeriodType(e.target.value as PeriodType)}
              aria-label="Target period"
            >
              {PERIOD_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label>
            <span>Start date</span>
            <input
              type="date"
              value={target.period_start}
              onChange={(e) => setTarget({ ...target, period_start: e.target.value })}
              aria-label="Period start"
            />
          </label>
          <label>
            <span>End date</span>
            <input
              type="date"
              value={target.period_end}
              onChange={(e) => setTarget({ ...target, period_end: e.target.value })}
              aria-label="Period end"
            />
          </label>
        </div>
        <div className="button-row" style={{ justifyContent: 'flex-end', marginTop: '0.75rem' }}>
          {editingId && (
            <button type="button" className="btn-secondary btn-sm" onClick={resetDraft}>
              Cancel Edit
            </button>
          )}
          <button
            type="button"
            className="btn-primary btn-md"
            disabled={!target.target_value || saving}
            onClick={() => void saveTarget()}
          >
            {saving ? 'Saving…' : editingId ? 'Update Target' : 'Add Target'}
          </button>
        </div>
      </div>

      <div className="targets-list-header">
        <h4>Active &amp; configured targets ({visibleTargets.length})</h4>
        <select
          value={filterUserId}
          onChange={(e) => setFilterUserId(e.target.value)}
          aria-label="Filter targets by user"
        >
          <option value="ALL">All scopes</option>
          <option value="BRANCH">Branch-wide only</option>
          {users.map((u) => (
            <option key={u.user_id} value={u.user_id}>{u.display_name || u.username}</option>
          ))}
        </select>
      </div>

      {visibleTargets.length === 0 ? (
        <p className="muted">No targets configured for this filter.</p>
      ) : (
        <div className="targets-card-grid">
          {visibleTargets.map((t) => {
            const p = progressMap[t.target_id];
            const pct = p?.percentage != null ? Number(p.percentage) : null;
            return (
              <article className="target-card" key={t.target_id}>
                <div className="target-card-top">
                  <div>
                    <b>{prettyType(t.target_type)}</b>
                    <div className="target-badges">
                      <span className="status-badge status-info">{t.user_name || 'Branch-wide'}</span>
                      <span className="status-badge status-neutral">{t.period_type}</span>
                    </div>
                  </div>
                  <div className="button-row">
                    <button type="button" className="btn-ghost btn-sm" onClick={() => startEdit(t)}>Edit</button>
                    <button type="button" className="btn-danger btn-sm" onClick={() => void removeTarget(t)}>Delete</button>
                  </div>
                </div>
                <div className="target-card-meta muted">
                  <span>{t.period_start} → {t.period_end}</span>
                  <span>
                    {p && p.achieved != null ? `${formatMetric(t.target_type, p.achieved)} / ` : ''}
                    <b>{formatMetric(t.target_type, t.target_value)}</b>
                  </span>
                </div>
                {pct !== null && (
                  <div className="target-progress-row">
                    <progress max="100" value={Math.min(100, Math.max(0, pct))} />
                    <b>{pct.toFixed(1)}%</b>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <h4>Target progress history</h4>
      {targetHistory.length === 0
        ? <p className="muted">No target history.</p>
        : targetHistory.map((t) => (
          <div className="stock-row" key={`history-${t.snapshot_id ?? t.target_id}`}>
            <span>{prettyType(t.target_type)} · {t.period_type} · {t.period_start} → {t.period_end}</span>
            <b>{t.percentage == null ? 'Not calculated' : `${money(t.percentage)}%`}</b>
          </div>
        ))}
    </section>
  );
}
