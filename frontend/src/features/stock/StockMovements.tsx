import { useEffect, useRef, useState } from 'react';
import { api, apiBlob } from '../../api/client';
import { formatQty, money } from '../../services/money';
import { formatDateTimeLocal, todayLocal } from '../../utils/date';
import { filterForExtension, saveBlob } from '../../lib/saveFile';
import { printHtml } from '../../lib/printHtml';
import { unitLabelHTML } from './unitLabel';
import { DamageRestockPanel, StockAdjustPanel } from './StockControlPanels';
import { useMyPermissions } from '../../hooks/useMyPermissions';

type Props = { isAdmin?: boolean; onError: (message: string) => void };

type MovementRow = {
  movement_id: string;
  occurred_at: string;
  item_id: string;
  item_code: string;
  description: string;
  movement_type: string;
  movement_label: string;
  tone: 'in' | 'out' | 'adjust' | string;
  direction: 'IN' | 'OUT' | string;
  quantity_delta: string | number;
  reference: string;
  user?: string | null;
  reason?: string | null;
};

type MovementType = { value: string; label: string };

type MovementPage = {
  rows: MovementRow[];
  total: number;
  limit: number;
  offset: number;
  summary: { total_in: string | number; total_out: string | number; net: string | number };
  movement_types: MovementType[];
};

type SerialRow = {
  serialized_unit_id: string;
  unit_id?: string;
  serial_number: string;
  item_id?: string;
  item_code: string;
  description: string;
  status?: string | null;
  tracking_method?: string | null;
  purchase_date?: string | null;
  purchase_invoice_no?: string | null;
  buy_cost?: string | number | null;
  sold_date?: string | null;
  sale_invoice_no?: string | null;
  customer_name?: string | null;
  warranty_status?: string | null;
  warranty_expiry_date?: string | null;
  warranty_type?: string | null;
  repair_no?: string | null;
};

type StockOverviewItem = {
  item_id: string;
  item_code: string;
  description: string;
  category_name?: string | null;
  item_kind: string;
  tracking_method: string;
  is_serialized: boolean;
  stock: string | number;
  low_stock_threshold: number;
  unit_total: number;
  unit_in_stock: number;
  unit_sold: number;
  unit_other: number;
  matched_serials: string[];
};

function canPrintUnitLabel(row: SerialRow): boolean {
  if (!row.tracking_method) return true;
  const method = row.tracking_method.toUpperCase();
  return method === 'INDIVIDUAL_UNIT' || method === 'IMEI';
}

const PAGE_SIZE = 200;

function monthStart() {
  return todayLocal().slice(0, 7) + '-01';
}

function formatDateTime(value?: string | null) {
  return formatDateTimeLocal(value);
}

function signedQty(value: string | number) {
  const amount = Number(value);
  if (Number.isNaN(amount)) return String(value);
  return `${amount > 0 ? '+' : ''}${formatQty(amount)}`;
}

export function StockMovements({ isAdmin = false, onError }: Props) {
  const permissions = useMyPermissions();
  const canAdjustStock = isAdmin || (permissions ?? []).includes('STOCK_ADJUST');
  const [rows, setRows] = useState<MovementRow[]>([]);
  const [movementTypes, setMovementTypes] = useState<MovementType[]>([]);
  const [summary, setSummary] = useState<MovementPage['summary']>({ total_in: 0, total_out: 0, net: 0 });
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayLocal);
  const [movementType, setMovementType] = useState('');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState('');
  const [tab, setTab] = useState<'movements' | 'overview' | 'serialized'>('movements');
  const [serial, setSerial] = useState('');
  const [serialRows, setSerialRows] = useState<SerialRow[]>([]);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [serialLoading, setSerialLoading] = useState(false);
  const [overviewQuery, setOverviewQuery] = useState('');
  const [overviewRows, setOverviewRows] = useState<StockOverviewItem[]>([]);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [expandedUnits, setExpandedUnits] = useState<Record<string, SerialRow[]>>({});
  const [expandedLoading, setExpandedLoading] = useState<string | null>(null);
  const queryMountedRef = useRef(false);

  const rangeError = !from || !to ? 'Choose both dates' : to < from ? 'End date cannot be before start date' : '';

  type LoadOverrides = { from?: string; to?: string; movementType?: string; appliedQuery?: string };

  async function load(nextOffset = offset, overrides: LoadOverrides = {}) {
    const activeFrom = overrides.from ?? from;
    const activeTo = overrides.to ?? to;
    const activeType = overrides.movementType ?? movementType;
    const activeQuery = overrides.appliedQuery ?? appliedQuery;
    if (!activeFrom || !activeTo) {
      onError('Choose both dates');
      return;
    }
    if (activeTo < activeFrom) {
      onError('End date cannot be before start date');
      return;
    }
    try {
      setLoading(true);
      const params = new URLSearchParams({
        from: activeFrom,
        to: activeTo,
        limit: String(PAGE_SIZE),
        offset: String(nextOffset),
      });
      if (activeType) params.set('movement_type', activeType);
      if (activeQuery) params.set('q', activeQuery);
      const result = await api<MovementPage>(`/inventory/movements?${params.toString()}`);
      setRows(result.rows);
      setTotal(result.total);
      setOffset(nextOffset);
      setSummary(result.summary);
      if (result.movement_types.length > 0) setMovementTypes(result.movement_types);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(0);
  }, []);

  // Fix 5: live 300ms debounced item search in Stock Movements
  useEffect(() => {
    if (!queryMountedRef.current) {
      queryMountedRef.current = true;
      return;
    }
    const id = window.setTimeout(() => {
      const nextQuery = query.trim();
      setAppliedQuery(nextQuery);
      void load(0, { appliedQuery: nextQuery });
    }, 300);
    return () => window.clearTimeout(id);
  }, [query]);

  // Fix 5 & 6: live 300ms debounced Serial / IMEI lookup (auto-loads on open)
  useEffect(() => {
    if (tab !== 'serialized') return;
    const id = window.setTimeout(() => {
      void findSerial(serial.trim(), true);
    }, serial.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [tab, serial]);

  // Fix 6: live 300ms debounced Stock Overview with IMEI matching
  useEffect(() => {
    if (tab !== 'overview') return;
    const id = window.setTimeout(() => {
      void loadOverview(overviewQuery.trim());
    }, overviewQuery.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [tab, overviewQuery]);

  async function loadOverview(q = '') {
    try {
      setOverviewLoading(true);
      const url = q
        ? `/inventory/stock-overview?q=${encodeURIComponent(q)}`
        : '/inventory/stock-overview';
      const data = await api<StockOverviewItem[]>(url);
      setOverviewRows(Array.isArray(data) ? data : []);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setOverviewLoading(false);
    }
  }

  async function toggleExpandItem(itemId: string) {
    if (expandedItemId === itemId) {
      setExpandedItemId(null);
      return;
    }
    setExpandedItemId(itemId);
    if (expandedUnits[itemId]) return;
    try {
      setExpandedLoading(itemId);
      const res = await api<{ units: SerialRow[] }>(`/inventory/items/${encodeURIComponent(itemId)}/units`);
      setExpandedUnits((prev) => ({ ...prev, [itemId]: res.units || [] }));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExpandedLoading(null);
    }
  }

  function applyFilters() {
    const nextQuery = query.trim();
    setAppliedQuery(nextQuery);
    void load(0, { appliedQuery: nextQuery });
  }

  function clearFilters() {
    const nextFrom = monthStart();
    const nextTo = todayLocal();
    setFrom(nextFrom);
    setTo(nextTo);
    setMovementType('');
    setQuery('');
    setAppliedQuery('');
    void load(0, { from: nextFrom, to: nextTo, movementType: '', appliedQuery: '' });
  }

  async function exportMovements(format: 'xlsx' | 'pdf') {
    if (rangeError) {
      onError(rangeError);
      return;
    }
    try {
      setExporting(format);
      const params = new URLSearchParams({ from, to });
      if (movementType) params.set('movement_type', movementType);
      if (appliedQuery) params.set('q', appliedQuery);
      const blob = await apiBlob(`/inventory/movements/export/${format}?${params.toString()}`);
      await saveBlob(
        `lovely-tech-stock-movements-${from}-to-${to}.${format}`,
        blob,
        filterForExtension(format),
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExporting('');
    }
  }

  async function findSerial(termOverride?: string, allowEmpty = false) {
    const term = (termOverride !== undefined ? termOverride : serial).trim();
    if (!term && !allowEmpty) {
      onError('Enter a serial number or IMEI.');
      return;
    }
    try {
      setSerialLoading(true);
      const rows = await api<SerialRow[]>(`/inventory/serialized/search?q=${encodeURIComponent(term)}`);
      setSerialRows(rows);
      setSelectedSerials([]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSerialLoading(false);
    }
  }

  async function printUnitLabels(rows: SerialRow[]) {
    const printable = rows.filter(canPrintUnitLabel);
    if (printable.length === 0) return;
    await printHtml(unitLabelHTML(printable), { onError });
  }

  function toggleSerial(row: SerialRow) {
    setSelectedSerials((current) => current.includes(row.serialized_unit_id)
      ? current.filter((id) => id !== row.serialized_unit_id)
      : [...current, row.serialized_unit_id]);
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + rows.length, total);

  return (
    <div className="stock-page">
      <div className="glass panel stock-page-header">
        <div className="section-head">
          <div>
            <span className="eyebrow">STOCK</span>
            <h2>Stock</h2>
            <p className="muted">Review movements, audit stock changes, and inspect unique serialized units/IMEIs.</p>
          </div>
        </div>
        <div className="stock-subtabs" role="tablist" aria-label="Stock sections">
          <button type="button" role="tab" aria-selected={tab === 'movements'} className={`stock-subtab${tab === 'movements' ? ' active' : ''}`} onClick={() => setTab('movements')}>Stock Movements</button>
          <button type="button" role="tab" aria-selected={tab === 'overview'} className={`stock-subtab${tab === 'overview' ? ' active' : ''}`} onClick={() => setTab('overview')}>Stock by Item</button>
          <button type="button" role="tab" aria-selected={tab === 'serialized'} className={`stock-subtab${tab === 'serialized' ? ' active' : ''}`} onClick={() => setTab('serialized')}>Serialized Units</button>
        </div>
      </div>

      {tab === 'overview' && (
      <div className="glass panel stock-movement-panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">CURRENT STOCK</span>
            <h3>Stock by item</h3>
            <p className="muted">Live search by item name, code, brand, model, or IMEI/serial. Expand serialized rows to view units.</p>
          </div>
        </div>
        <div className="search-row" style={{ marginBottom: 'var(--space-3)' }}>
          <input
            value={overviewQuery}
            onChange={(e) => setOverviewQuery(e.target.value)}
            placeholder="Search item name, code, or IMEI / serial…"
            aria-label="Search stock overview"
          />
          {overviewQuery && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setOverviewQuery('')}>Clear</button>
          )}
        </div>
        {overviewLoading && overviewRows.length === 0 ? (
          <div className="empty-state"><b>Loading stock…</b></div>
        ) : overviewRows.length === 0 ? (
          <div className="empty-state"><b>No matching items found</b></div>
        ) : (
          <div className="stock-movement-table-wrap">
            <table className="report-table stock-movement-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Category</th>
                  <th>Tracking</th>
                  <th className="num">Stock</th>
                  <th>Units</th>
                </tr>
              </thead>
              <tbody>
                {overviewRows.map((it) => {
                  const isExp = expandedItemId === it.item_id;
                  const unitList = expandedUnits[it.item_id] || [];
                  return (
                    <>
                      <tr key={it.item_id} className={isExp ? 'glass-selected' : undefined}>
                        <td className="movement-item">
                          <b>{it.item_code}</b>
                          <small>{it.description}</small>
                          {it.matched_serials.length > 0 && (
                            <small className="rp-mono">Matched IMEI: {it.matched_serials.slice(0, 5).join(', ')}</small>
                          )}
                        </td>
                        <td>{it.category_name || '—'}</td>
                        <td><span className="status-badge status-neutral">{it.tracking_method}</span></td>
                        <td className="num"><b>{formatQty(it.stock)}</b></td>
                        <td>
                          {it.is_serialized ? (
                            <button type="button" className="btn-secondary btn-sm" onClick={() => void toggleExpandItem(it.item_id)}>
                              {isExp ? 'Hide Units' : `View Units (${it.unit_in_stock}/${it.unit_total})`}
                            </button>
                          ) : (
                            <span className="muted">Counted</span>
                          )}
                        </td>
                      </tr>
                      {isExp && (
                        <tr key={`${it.item_id}-units`}>
                          <td colSpan={5} style={{ padding: 'var(--space-3)' }}>
                            {expandedLoading === it.item_id ? (
                              <span className="muted">Loading units…</span>
                            ) : unitList.length === 0 ? (
                              <span className="muted">No serialized units recorded for this item.</span>
                            ) : (
                              <table className="data-table data-table--compact" style={{ width: '100%' }}>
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
                                  {unitList.map((u) => (
                                    <tr key={u.serialized_unit_id}>
                                      <td className="rp-mono"><b>{u.serial_number}</b></td>
                                      <td><span className={`status-badge ${u.status === 'IN_STOCK' ? 'status-success' : u.status === 'SOLD' ? 'status-info' : 'status-danger'}`}>{u.status}</span></td>
                                      <td>{u.purchase_date || '—'}{u.purchase_invoice_no ? ` · ${u.purchase_invoice_no}` : ''}</td>
                                      {isAdmin && <td className="num">{u.buy_cost != null ? `Rs. ${money(u.buy_cost)}` : '—'}</td>}
                                      <td>{u.sale_invoice_no ? `${u.customer_name || 'Walk-in'} · ${u.sale_invoice_no}${u.sold_date ? ` (${u.sold_date})` : ''}` : u.repair_no ? `Repair ${u.repair_no}` : '—'}</td>
                                      <td>{u.warranty_status ? `${u.warranty_status}${u.warranty_expiry_date ? ` (exp ${u.warranty_expiry_date})` : ''}` : '—'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {tab === 'movements' && (
      <div className="glass panel stock-movement-panel">
        <div className="section-head stock-movement-head">
          <div>
            <span className="eyebrow">STOCK MOVEMENTS &amp; AUDIT</span>
            <h3>Movement history</h3>
            <p className="muted">Every quantity change with its reference, user and reason - so a stock count can always be explained.</p>
          </div>
          <div className="button-row">
            <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void load(offset)}>{loading ? 'Refreshing...' : 'Refresh'}</button>
            <button className="btn-secondary btn-md" disabled={!!exporting || !!rangeError} onClick={() => void exportMovements('xlsx')}>{exporting === 'xlsx' ? 'Exporting...' : 'Export Excel'}</button>
            <button className="btn-secondary btn-md" disabled={!!exporting || !!rangeError} onClick={() => void exportMovements('pdf')}>{exporting === 'pdf' ? 'Exporting...' : 'Export PDF'}</button>
          </div>
        </div>

        <div className="report-grid stock-movement-summary">
          <div className="metric metric-animated"><span>Stock In</span><b className="movement-qty-in">+{formatQty(summary.total_in)}</b></div>
          <div className="metric metric-animated"><span>Stock Out</span><b className="movement-qty-out">-{formatQty(summary.total_out)}</b></div>
          <div className="metric metric-animated"><span>Net Change</span><b>{signedQty(summary.net)}</b></div>
          <div className="metric metric-animated"><span>Movements</span><b>{total}</b></div>
        </div>

        <div className="stock-movement-filters">
          <label>
            <span>From</span>
            <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
          </label>
          <label>
            <span>Movement Type</span>
            <select value={movementType} onChange={(event) => setMovementType(event.target.value)}>
              <option value="">All movements</option>
              {movementTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
            </select>
          </label>
          <label className="stock-movement-search">
            <span>Item Search</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') applyFilters(); }}
              placeholder="Code or name"
            />
          </label>
          <div className="stock-movement-filter-actions">
            <button className="btn-primary btn-md" disabled={loading || !!rangeError} onClick={applyFilters}>{loading ? 'Loading...' : 'Apply'}</button>
            <button className="btn-ghost btn-md" disabled={loading} onClick={clearFilters}>Reset</button>
          </div>
        </div>
        {rangeError && <p className="field-error">{rangeError}</p>}

        {loading && rows.length === 0 && (
          <div className="empty-state"><b>Loading stock movements...</b><span>Reading the audit trail for the selected range.</span></div>
        )}

        {!loading && rows.length === 0 && (
          <div className="empty-state">
            <b>No stock movements in this range</b>
            <span>Change the dates or movement type. Purchases, sales, returns, repair parts and adjustments all appear here.</span>
          </div>
        )}

        {rows.length > 0 && (
          <div className="stock-movement-table-wrap">
            <table className="report-table stock-movement-table">
              <thead>
                <tr>
                  <th>Date / Time</th>
                  <th>Item</th>
                  <th>Movement Type</th>
                  <th className="num">Qty Change</th>
                  <th>Reference</th>
                  <th>User</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const amount = Number(row.quantity_delta);
                  const inMove = amount > 0;
                  return (
                    <tr key={row.movement_id}>
                      <td className="movement-time">{formatDateTime(row.occurred_at)}</td>
                      <td className="movement-item">
                        <b>{row.item_code}</b>
                        <small>{row.description}</small>
                      </td>
                      <td><span className={`movement-badge movement-${row.tone} movement-type-${String(row.movement_type || '').toLowerCase()}`}>{row.movement_label}</span></td>
                      <td className={`num movement-qty ${inMove ? 'movement-qty-in' : 'movement-qty-out'}`}>{signedQty(row.quantity_delta)}</td>
                      <td className="movement-ref">{row.reference || '-'}</td>
                      <td>{row.user || '-'}</td>
                      <td className="movement-reason">{row.reason || '-'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="stock-movement-pager">
            <span className="muted">Showing {pageStart}-{pageEnd} of {total}</span>
            <div className="button-row">
              <button className="btn-secondary btn-sm" disabled={loading || offset === 0} onClick={() => void load(Math.max(0, offset - PAGE_SIZE))}>Newer</button>
              <button className="btn-secondary btn-sm" disabled={loading || offset + PAGE_SIZE >= total} onClick={() => void load(offset + PAGE_SIZE)}>Older</button>
            </div>
          </div>
        )}
      </div>
      )}

      {tab === 'serialized' && (
      <div className="glass panel stock-serialized-panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">SERIAL / IMEI</span>
            <h3>Serialized unit lookup</h3>
            <p className="muted">Check the current status of a serialized unit without leaving the audit trail.</p>
          </div>
        </div>
        <div className="search-row">
          <input placeholder="Search IMEI / Serial / barcode" value={serial} onChange={(event) => setSerial(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void findSerial(serial.trim(), true); }} />
          <button className="btn-primary btn-md" disabled={serialLoading} onClick={() => void findSerial(serial.trim(), true)}>{serialLoading ? 'Searching...' : 'Find Serial / IMEI'}</button>
        </div>
        {serialRows.length > 0 && (
          <div className="unit-print-toolbar">
            <span className="muted">{selectedSerials.length} selected</span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={selectedSerials.length === 0}
              onClick={() => void printUnitLabels(serialRows.filter((row) => selectedSerials.includes(row.serialized_unit_id)))}
            >
              Print labels
            </button>
          </div>
        )}
        {serialRows.length > 0 && (
          <div className="list-stack">
            {serialRows.map((row) => {
              const printable = canPrintUnitLabel(row);
              return (
              <div className="stock-row unit-row" key={row.serialized_unit_id}>
                <span className="unit-row-main">
                  {printable && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.serial_number}`}
                      checked={selectedSerials.includes(row.serialized_unit_id)}
                      onChange={() => toggleSerial(row)}
                    />
                  )}
                  <span>
                    <b className="rp-mono">{row.serial_number}</b> | {row.item_code} | {row.description}
                    {row.purchase_date ? ` · Purchased ${row.purchase_date}` : ''}
                    {row.purchase_invoice_no ? ` (${row.purchase_invoice_no})` : ''}
                    {row.sale_invoice_no ? ` · Sold to ${row.customer_name || 'Walk-in'} (${row.sale_invoice_no})` : ''}
                    {row.warranty_status ? ` · Warranty: ${row.warranty_status}` : ''}
                    {isAdmin && row.buy_cost != null ? ` · Cost Rs. ${money(row.buy_cost)}` : ''}
                  </span>
                </span>
                <span className="unit-row-actions">
                  <b>{row.status || '-'}</b>
                  {printable && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void printUnitLabels([row])}
                    >
                      Print label
                    </button>
                  )}
                </span>
              </div>
              );
            })}
          </div>
        )}
        {!serialLoading && serialRows.length === 0 && <p className="muted">No serial search yet.</p>}
      </div>
      )}

      {canAdjustStock && (
        <>
          <details className="glass panel stock-admin-panel">
            <summary className="stock-admin-summary">Stock Adjustment</summary>
            <div style={{ marginTop: 'var(--space-3)' }}>
              <StockAdjustPanel onError={onError} />
            </div>
          </details>

          <details className="glass panel stock-admin-panel">
            <summary className="stock-admin-summary">Damage / Loss Records</summary>
            <div style={{ marginTop: 'var(--space-3)' }}>
              <DamageRestockPanel onError={onError} />
            </div>
          </details>
        </>
      )}
    </div>
  );
}
