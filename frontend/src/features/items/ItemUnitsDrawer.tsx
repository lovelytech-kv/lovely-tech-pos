import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { money } from '../../services/money';

export type UnitDetailRow = {
  unit_id: string;
  serialized_unit_id: string;
  serial_number: string;
  status: string;
  item_id: string;
  item_code: string;
  description: string;
  tracking_method?: string;
  purchase_date?: string | null;
  purchase_invoice_no?: string | null;
  buy_cost?: string | number | null;
  sold_date?: string | null;
  sale_invoice_no?: string | null;
  customer_name?: string | null;
  customer_contact?: string | null;
  warranty_no?: string | null;
  warranty_status?: string | null;
  warranty_expiry_date?: string | null;
  warranty_type?: string | null;
  repair_no?: string | null;
};

type UnitsPayload = {
  item_id: string;
  item_code: string;
  description: string;
  tracking_method: string;
  total: number;
  status_counts: Record<string, number>;
  units: UnitDetailRow[];
};

const UNIT_STATUS_TONE: Record<string, string> = {
  IN_STOCK: 'status-success',
  SOLD: 'status-info',
  DAMAGED: 'status-danger',
  WRITTEN_OFF: 'status-danger',
  ATTACHED_TO_REPAIR: 'status-warning',
  RETURNED: 'status-neutral',
};

function formatStatus(raw?: string | null): string {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '—';
  return s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function ItemUnitsDrawer({
  itemId,
  itemCode,
  description,
  isAdmin,
  onClose,
  onError,
}: {
  itemId: string;
  itemCode: string;
  description: string;
  isAdmin: boolean;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [data, setData] = useState<UnitsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  async function load(q = query, status = statusFilter) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (status && status !== 'ALL') params.set('status', status);
      const qs = params.toString();
      const url = qs
        ? `/inventory/items/${encodeURIComponent(itemId)}/units?${qs}`
        : `/inventory/items/${encodeURIComponent(itemId)}/units`;
      const res = await api<UnitsPayload>(url);
      setData(res);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const id = window.setTimeout(() => { void load(query, statusFilter); }, query.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [itemId, query, statusFilter]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const counts = data?.status_counts ?? {};
  const units = data?.units ?? [];

  return (
    <Modal
      overlayClassName="modal-overlay drawer-overlay"
      zIndex={9992}
      role="dialog"
      ariaModal
      ariaLabel={`Units for ${description}`}
      onBackdropClick={onClose}
    >
      <div className="drawer-card units-drawer-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">UNIQUE UNITS · {itemCode}</span>
            <h3>{description}</h3>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-sm)' }}>
              IMEI / serial numbers, purchase dates, stock status, customer sales, and warranty details.
            </p>
          </div>
          <button type="button" className="modal-close" aria-label="Close units drawer" onClick={onClose}>
            <Icon name="close-x" size={16} />
          </button>
        </div>

        <div className="modal-body units-drawer-body">
          <div className="warranty-summary">
            <div className="warranty-kpi warranty-kpi--neutral"><span>Total</span><b>{data?.total ?? 0}</b></div>
            <div className="warranty-kpi warranty-kpi--success"><span>In Stock</span><b>{counts.IN_STOCK ?? 0}</b></div>
            <div className="warranty-kpi warranty-kpi--info"><span>Sold</span><b>{counts.SOLD ?? 0}</b></div>
            <div className="warranty-kpi warranty-kpi--danger"><span>Damaged</span><b>{(counts.DAMAGED ?? 0) + (counts.WRITTEN_OFF ?? 0)}</b></div>
          </div>

          <div className="search-row" style={{ gap: 'var(--space-2)' }}>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search IMEI / serial number…"
              aria-label="Search units by IMEI or serial"
            />
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter unit status">
              <option value="ALL">All statuses</option>
              <option value="IN_STOCK">In stock</option>
              <option value="SOLD">Sold</option>
              <option value="ATTACHED_TO_REPAIR">In repair</option>
              <option value="DAMAGED">Damaged</option>
              <option value="WRITTEN_OFF">Written off</option>
              <option value="RETURNED">Returned</option>
            </select>
          </div>

          {loading && units.length === 0 ? (
            <div className="empty-state"><b>Loading units…</b></div>
          ) : units.length === 0 ? (
            <div className="empty-state">
              <b>No units found</b>
              <span>Units are added when you record purchases with IMEI/serial numbers.</span>
            </div>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table data-table--compact units-table">
                <thead>
                  <tr>
                    <th>IMEI / Serial</th>
                    <th>Status</th>
                    <th>Purchase</th>
                    {isAdmin && <th className="num">Buy Cost</th>}
                    <th>Sold / Usage</th>
                    <th>Warranty</th>
                  </tr>
                </thead>
                <tbody>
                  {units.map((u) => {
                    const st = String(u.status || '').toUpperCase();
                    return (
                      <tr key={u.unit_id}>
                        <td><b className="rp-mono">{u.serial_number}</b></td>
                        <td>
                          <span className={`status-badge ${UNIT_STATUS_TONE[st] ?? 'status-neutral'}`}>
                            {formatStatus(st)}
                          </span>
                        </td>
                        <td>
                          <div className="rh-cell-stack">
                            <span>{u.purchase_date || '—'}</span>
                            {u.purchase_invoice_no && <small className="muted">{u.purchase_invoice_no}</small>}
                          </div>
                        </td>
                        {isAdmin && (
                          <td className="num">
                            {u.buy_cost != null ? `Rs. ${money(u.buy_cost)}` : '—'}
                          </td>
                        )}
                        <td>
                          {u.sale_invoice_no ? (
                            <div className="rh-cell-stack">
                              <span>{u.customer_name || 'Walk-in'}</span>
                              <small className="muted">{u.sale_invoice_no}{u.sold_date ? ` · ${u.sold_date}` : ''}</small>
                            </div>
                          ) : u.repair_no ? (
                            <span className="muted">Repair {u.repair_no}</span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {u.warranty_status ? (
                            <div className="rh-cell-stack">
                              <span className={`status-badge ${u.warranty_status === 'ACTIVE' ? 'status-success' : u.warranty_status === 'EXPIRED' ? 'status-danger' : 'status-neutral'}`}>
                                {String(u.warranty_type || '').toUpperCase() === 'CHECKING ONLY' && u.warranty_status === 'ACTIVE'
                                  ? 'Checking only'
                                  : formatStatus(u.warranty_status)}
                              </span>
                              {u.warranty_expiry_date && <small className="muted">Exp: {u.warranty_expiry_date}</small>}
                            </div>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="drawer-footer">
          <button type="button" className="btn-ghost btn-md" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
