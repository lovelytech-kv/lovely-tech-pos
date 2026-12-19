import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { money } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { todayLocal } from '../../utils/date';
import { toast } from '../../ui/toast';

const today = todayLocal;

const TARGET_TYPES = [
  'SALES_AMOUNT',
  'ITEM_SALES_PROFIT',
  'REPAIR_INCOME',
  'REPAIR_PROFIT',
  'BILLS_COUNT',
  'ITEMS_SOLD_COUNT',
] as const;

type TargetDraft = {
  target_type: string;
  target_value: string;
  period_type: string;
  period_start: string;
  period_end: string;
};

/**
 * Chunk 43 — Targets used to live on the removed Admin tab. They are user
 * management configuration, so they now sit inside the Users workspace.
 */
export function UserTargetsPanel({ onError }: { onError: (message: string) => void }) {
  const [targets, setTargets] = useState<any[]>([]);
  const [targetHistory, setTargetHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState<TargetDraft>({
    target_type: 'SALES_AMOUNT',
    target_value: '',
    period_type: 'DAILY',
    period_start: today(),
    period_end: today(),
  });

  async function load() {
    try {
      setLoading(true);
      const [rows, history] = await Promise.all([
        api<any[]>('/admin/targets'),
        api<any[]>('/reports/target-history', {
          method: 'POST',
          body: JSON.stringify({ start: '2000-01-01', end: '2100-12-31' }),
        }),
      ]);
      setTargets(rows);
      setTargetHistory(history);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function addTarget() {
    if (!target.target_value) return onError('Target value is required.');
    try {
      await api('/admin/targets', {
        method: 'POST',
        body: JSON.stringify({ ...target, target_value: String(target.target_value) }),
      });
      setTarget({ ...target, target_value: '' });
      toast.success('Target added.');
      await load();
    } catch (err) {
      onError((err as Error).message);
    }
  }

  return (
    <section className="glass panel" aria-labelledby="user-targets-title">
      <div className="section-head">
        <div>
          <span className="eyebrow">USER MANAGEMENT</span>
          <h3 id="user-targets-title">Sales targets</h3>
          <p className="muted">Set daily or monthly targets that cashier and admin performance is measured against.</p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <div className="form-grid compact">
        <select value={target.target_type} onChange={(e) => setTarget({ ...target, target_type: e.target.value })} aria-label="Target type">
          {TARGET_TYPES.map((x) => <option key={x}>{x}</option>)}
        </select>
        <input {...moneyInputProps(target.target_value, (v) => setTarget({ ...target, target_value: v }))} placeholder="Target value" aria-label="Target value" />
        <select value={target.period_type} onChange={(e) => setTarget({ ...target, period_type: e.target.value })} aria-label="Target period">
          <option>DAILY</option>
          <option>MONTHLY</option>
        </select>
        <input type="date" value={target.period_start} onChange={(e) => setTarget({ ...target, period_start: e.target.value })} aria-label="Period start" />
        <input type="date" value={target.period_end} onChange={(e) => setTarget({ ...target, period_end: e.target.value })} aria-label="Period end" />
        <button type="button" disabled={!target.target_value} onClick={() => void addTarget()}>Add Target</button>
      </div>
      {targets.length === 0
        ? <p className="muted">No targets configured yet.</p>
        : targets.map((t) => (
          <div className="stock-row" key={t.target_id}>
            <span>{t.target_type} · {t.period_start} → {t.period_end}</span>
            <b>{t.target_value}</b>
          </div>
        ))}
      <h4>Target progress history</h4>
      {targetHistory.length === 0
        ? <p className="muted">No target history.</p>
        : targetHistory.map((t) => (
          <div className="stock-row" key={`history-${t.target_id}`}>
            <span>{t.target_type} · {t.period_start} → {t.period_end}</span>
            <b>{t.percentage == null ? 'Not calculated' : `${money(t.percentage)}%`}</b>
          </div>
        ))}
    </section>
  );
}
