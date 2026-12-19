import { useEffect, useState } from 'react';
import { api } from '../../api/client';

export function AuditLogPanel({ onError }: { onError: (message: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    try {
      setLoading(true);
      const data = await api<any[]>('/admin/audit');
      setRows(Array.isArray(data) ? data : []);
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

  return (
    <div className="glass panel">
      <div className="section-head">
        <div>
          <h3>Audit Report</h3>
          <p className="muted">Recent security, stock, sale and admin configuration changes.</p>
        </div>
        <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void load()}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {loading && rows.length === 0 ? (
        <p className="muted">Loading audit history…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No audit entries yet.</p>
      ) : (
        rows.slice(0, 50).map((x) => (
          <div className="audit-row" key={x.audit_id}>
            <span>
              {x.timestamp ? new Date(x.timestamp).toLocaleString() : '—'} · {x.action_type} · {x.entity_type}
            </span>
            <small>{x.reason || ''}</small>
          </div>
        ))
      )}
    </div>
  );
}
