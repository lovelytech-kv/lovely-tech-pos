import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { money, moneyAdd } from '../../services/money';

export function ApprovalRequestsPanel({ onError }: { onError: (message: string) => void }) {
  const [approvals, setApprovals] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    try {
      setLoading(true);
      const data = await api<any[]>('/admin/approvals');
      setApprovals(Array.isArray(data) ? data : []);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function review(a: any, approve: boolean) {
    try {
      await api(`/approvals/${a.approval_id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          approve,
          version: a.version ?? null,
          reject_reason: approve ? null : 'Rejected by Admin',
        }),
      });
      await load();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  const pending = approvals.filter((x) => x.status === 'PENDING');

  return (
    <details className="glass panel">
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
        Approval Requests ({pending.length} pending)
      </summary>
      <div style={{ marginTop: 'var(--space-3)' }}>
        <div className="button-row" style={{ marginBottom: 'var(--space-2)' }}>
          <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void load()}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {pending.length === 0 ? (
          <p className="muted">No pending approval requests.</p>
        ) : (
          pending.map((x) => (
            <div className="claim-row" key={x.approval_id}>
              <span>
                <b>{x.approval_action_id || x.action_type}</b> ·{' '}
                {String(x.action_type).replaceAll('_', ' ')}
                {x.payload?.discount_percent != null && (
                  <> · discount {money(x.payload.discount_percent)}%</>
                )}
                {Array.isArray(x.payload?.sale?.lines) && (
                  <>
                    {' '}· {x.payload.sale.lines.length} line(s), Rs.{' '}
                    {money(
                      x.payload.sale.payments?.reduce(
                        (t: string, p: any) => moneyAdd(t, p.amount),
                        '0',
                      ) || '0',
                    )}{' '}
                    to pay
                  </>
                )}
                <small> requested {x.requested_at ? new Date(x.requested_at).toLocaleString() : ''}</small>
              </span>
              <button type="button" onClick={() => void review(x, true)}>Approve</button>
              <button type="button" className="btn-danger btn-md" onClick={() => void review(x, false)}>
                Reject
              </button>
            </div>
          ))
        )}
      </div>
    </details>
  );
}
